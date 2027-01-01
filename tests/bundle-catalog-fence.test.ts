import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "vite";
import { expect, test } from "vitest";
import { bundleCatalogFencePlugin } from "../scripts/bundle-catalog-fence.ts";
import { scratchDir } from "./helpers/scratchDirs.ts";

/**
 * The preload and the panel library keep only the messages they call: their
 * builds refuse a bundle that holds the compiled catalog's table of every
 * message by name (INF-21859's approved plan, part "catalog-out"). Each
 * fixture is a bundle in their shape: an entry, a catalog as the compiler
 * writes it, and the reader that words a saved fact by its message's name.
 * The main build's entries share one catalog, and it refuses only a silence
 * guard that loads it (the same plan, part "guard-light").
 */

function bundle(files: Record<string, string>): string {
  const dir = realpathSync(scratchDir("catalog-fence-"));
  const all: Record<string, string> = {
    "src/shared/i18n/messages.generated.ts": [
      "export function recordDropTask(): string {",
      "  return `Drop it`;",
      "}",
      "export function uiChecksFailed({ check }: { check: string }): string {",
      "  return check + ' failed';",
      "}",
      "export const MESSAGES = { recordDropTask, uiChecksFailed };",
      "",
    ].join("\n"),
    "src/shared/i18n/said.ts": [
      'import { MESSAGES } from "./messages.generated.ts";',
      "export const said = (m: keyof typeof MESSAGES) => ({ m });",
      "/* @__NO_SIDE_EFFECTS__ */",
      "export function englishOf(fact: { m: string }): string {",
      "  return (MESSAGES as Record<string, (input: object) => string>)[fact.m]?.({}) ?? '';",
      "}",
      "",
    ].join("\n"),
    ...files,
  };
  for (const [name, text] of Object.entries(all)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}

function buildBundle(
  dir: string,
  input: string | Record<string, string> = join(dir, "entry.ts"),
  only?: string,
) {
  return build({
    configFile: false,
    logLevel: "silent",
    root: dir,
    plugins: [bundleCatalogFencePlugin(dir, only)],
    build: {
      write: false,
      rollupOptions: { input, preserveEntrySignatures: "strict" },
    },
  });
}

test("a bundle that words a message by its name is refused, naming the way to it", async () => {
  const dir = bundle({
    "entry.ts": 'export { DROP_TASK_LABEL } from "./src/shared/recordDrop.ts";\n',
    "src/shared/recordDrop.ts": [
      'import { englishOf, said } from "./i18n/said.ts";',
      'export const DROP_TASK_LABEL = englishOf(said("recordDropTask"));',
      "",
    ].join("\n"),
  });
  await expect(buildBundle(dir)).rejects.toThrow(
    "came in through entry.ts -> src/shared/recordDrop.ts, by DROP_TASK_LABEL -> englishOf -> MESSAGES.",
  );
});

test("a bundle whose load-time work reads such words is refused, though nothing reads the answer", async () => {
  const dir = bundle({
    "entry.ts": [
      'import { isLost } from "./src/shared/plainProblem.ts";',
      "console.log(isLost(document.title));",
      "",
    ].join("\n"),
    "src/shared/plainProblem.ts": [
      'import { englishOf, said } from "./i18n/said.ts";',
      'const RULES = [{ byClass: true, line: englishOf(said("recordDropTask")) }];',
      "export const WORD_RULES = RULES.filter((rule) => !rule.byClass);",
      "export const isLost = (error: string) => error.includes('ENOTFOUND');",
      "",
    ].join("\n"),
  });
  await expect(buildBundle(dir)).rejects.toThrow(
    "came in through entry.ts -> src/shared/plainProblem.ts, by code run at load -> RULES -> englishOf -> MESSAGES.",
  );
});

test("a bundle that calls its messages, and imports the by-name reader it never runs, builds", async () => {
  const dir = bundle({
    "entry.ts": 'export { DROP_TASK_LABEL } from "./src/shared/recordDrop.ts";\n',
    "src/shared/recordDrop.ts": [
      'import * as m from "./i18n/messages.generated.ts";',
      'import { englishOf, said } from "./i18n/said.ts";',
      "export const DROP_TASK_LABEL = m.recordDropTask();",
      'export const DROP_REVIEW_STALE = englishOf(said("uiChecksFailed"));',
      "",
    ].join("\n"),
  });
  await expect(buildBundle(dir)).resolves.toBeDefined();
});

/**
 * A main build in small: a window that words saved facts and shows the line
 * another computer runs, beside a guard that takes its quoting from `file`.
 */
function buildMain(file: "joinCommand" | "powerShellWord") {
  const quoting = `export const powerShellWord = (text: string) => "'" + text + "'";`;
  const dir = bundle({
    "window.ts": [
      'import { joinCommand } from "./src/core/devices/joinCommand.ts";',
      'import { englishOf } from "./src/shared/i18n/said.ts";',
      "console.log(joinCommand(document.title), englishOf({ m: document.title }));",
      "",
    ].join("\n"),
    "guard.ts": 'import "./src/core/silence/taskStart.ts";\n',
    "src/core/silence/taskStart.ts": [
      `import { powerShellWord } from "../devices/${file}.ts";`,
      "console.log(powerShellWord(document.title));",
      "",
    ].join("\n"),
    "src/core/devices/powerShellWord.ts": `${quoting}\n`,
    "src/core/devices/joinCommand.ts": [
      'import * as m from "../../shared/i18n/messages.generated.ts";',
      quoting,
      "export const joinCommand = (link: string) => m.recordDropTask() + powerShellWord(link);",
      "",
    ].join("\n"),
  });
  return buildBundle(
    dir,
    { window: join(dir, "window.ts"), guard: join(dir, "guard.ts") },
    "guard",
  );
}

test("a guard that takes one function from a file that words messages is refused, naming the imports", async () => {
  await expect(buildMain("joinCommand")).rejects.toThrow(
    "guard loads src/shared/i18n/messages.generated.ts with its table of every message (MESSAGES); it came in through guard.ts -> src/core/silence/taskStart.ts -> src/core/devices/joinCommand.ts -> src/shared/i18n/messages.generated.ts.",
  );
});

test("a guard that reaches no message builds beside a window that holds them all", async () => {
  await expect(buildMain("powerShellWord")).resolves.toBeDefined();
});
