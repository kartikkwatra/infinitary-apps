/**
 * Main's own checks over a stranger's change (docs/outside-intake.md, "Reviewed on GitHub"). The
 * intent is the maintainer's choice of Dec 30, 2026, "Improve it and test again": "A job with no key
 * runs main's own scripts on each change, and gives the readers the results", under the approved
 * plan's rule that nothing of a change runs before a review passes it.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, it } from "vitest";
import { CHECKS, checkVersion } from "../scripts/intake/review/checks";
import { scratchDir } from "./helpers/scratchDirs";

const ROOT = resolve(import.meta.dirname, "..");

/** A check that refuses a file holding "bad", and loads what `how` says on its way. */
const reads = (how = "") => `import { readdirSync, readFileSync } from "node:fs";
${how}
const bad = readdirSync("docs").filter((name) => readFileSync("docs/" + name, "utf8").includes("bad"));
if (bad.length) { console.error("docs/" + bad[0] + ": a page says bad"); process.exit(1); }
`;

const BUILDS = `import { copyFileSync, mkdirSync } from "node:fs";
mkdirSync(".built", { recursive: true });
copyFileSync("docs/list.txt", ".built/words");
`;

/** Main as the checks find it: each script small, and named in package.json as \`pnpm check\` names it. */
const MAIN: Record<string, string> = {
  ".gitignore": "node_modules\n.built\n",
  "package.json": JSON.stringify({
    type: "module",
    scripts: {
      check:
        "node scripts/check.ts node scripts/old-names.ts , node scripts/limits.ts , node scripts/page-notes.ts , node scripts/home-only.ts , node scripts/raw-words.ts , node scripts/root-has.ts , node scripts/second-copies.ts",
    },
  }),
  "docs/page.md": "Fine.\n",
  "docs/list.txt": "one\n",
  "src/words.ts": 'export const words = "main";\n',
  "src/later.ts": "export {};\n",
  "tsconfig.json": "{}\n",
  // Builds the word catalogs' modules, which no commit holds.
  "scripts/generate-messages.ts": BUILDS,
  "scripts/file-sizes.ts": "",
  "scripts/release-notes.ts": "",
  // Builds the catalogs again from the words it finds, and writes compiled code unless told not to.
  "scripts/typecheck.ts": reads(
    `import { appendFileSync } from "node:fs";
appendFileSync(".built/order", "typecheck\\n");
if (!process.argv.includes("--noEmit")) { console.error("it writes compiled code"); process.exit(1); }
${BUILDS}`,
  ),
  // Reads the built catalogs, a while after it starts.
  "scripts/second-copies.ts": reads(
    `import { appendFileSync } from "node:fs";
await new Promise((done) => setTimeout(done, 500));
appendFileSync(".built/order", "second-copies\\n");
if (readFileSync(".built/words", "utf8").includes("bad")) { console.error("a catalog says bad"); process.exit(1); }`,
  ),
  // Reads files alone.
  "scripts/old-names.ts": reads(),
  // Refuses main itself.
  "scripts/limits.ts": 'console.error("main is over a limit"); process.exit(1);\n',
  // Loads a file of the app by name.
  "scripts/page-notes.ts": reads('import "../src/words.ts";'),
  // Loads one it works out while it runs, and goes on when that fails.
  "scripts/home-only.ts": reads('await import("../src/" + "later.ts").catch(() => {});'),
  // Starts a program that loads one.
  "scripts/raw-words.ts": reads(
    'import { spawnSync } from "node:child_process";\nspawnSync("node", ["src/later.ts"]);',
  ),
  // Loads one through `require`.
  "scripts/root-has.ts": reads(
    'import { createRequire } from "node:module";\ncreateRequire(import.meta.url)("../src/later.ts");',
  ),
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Octo",
      "-c",
      "user.email=octo@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trim();

/** Main in a repository of its own, and a function that commits a change of `files` on it. */
function world() {
  const tree = join(scratchDir("outside-review-checks-"), "tree");
  const write = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(tree, path)), { recursive: true });
      writeFileSync(join(tree, path), text);
    }
  };
  write(MAIN);
  // Stands in for the packages. Like Biome 2.5.8 it takes a word that starts with a dash as an
  // option until "--", and `--help` ends it well; it refuses a file that holds "var".
  write({
    "node_modules/.bin/biome":
      '#!/bin/sh\nfor each; do shift; [ "$each" = -- ] && break; [ "$each" = --help ] && exit 0; done\n! grep -l -e "^var" -- "$@"\n',
  });
  execFileSync("chmod", ["+x", join(tree, "node_modules/.bin/biome")]);
  git(tree, "init", "--quiet", "--initial-branch=main");
  git(tree, "add", ".");
  git(tree, "commit", "--quiet", "-m", "chore: main");
  const main = git(tree, "rev-parse", "HEAD");
  const change = (files: Record<string, string>, gone: string[] = []) => {
    git(tree, "checkout", "--quiet", "--detach", main);
    write(files);
    for (const path of gone) rmSync(join(tree, path));
    git(tree, "add", "--force", "--", ...Object.keys(files), ...gone);
    git(tree, "commit", "--quiet", "-m", "fix: a change");
    const head = git(tree, "rev-parse", "HEAD");
    git(tree, "checkout", "--quiet", "--detach", main);
    return head;
  };
  return { tree, main, change };
}

it("names each check that refuses the change and not main, with what it printed", async () => {
  const { tree, main, change } = world();
  const head = change({ "docs/new.md": "This is bad.\n" });
  const found = await checkVersion({ tree, head });

  const said = "docs/new.md: a page says bad";
  expect(found).toMatchObject({ head, main, merges: true });
  expect(found.refused).toEqual(
    [
      "home-only",
      "old-names",
      "page-notes",
      "raw-words",
      "root-has",
      "second-copies",
      "typecheck",
    ].map((check) => ({ check, said })),
  );
  expect(found.notRun).toEqual([
    { check: "limits", why: "it refuses main too, so it says nothing about the change" },
  ]);
  expect(found.passed).toEqual(["biome", "release-notes", "size-headroom"]);
  // The next version read here starts from main again.
  expect([git(tree, "rev-parse", "HEAD"), git(tree, "status", "--short")]).toEqual([main, ""]);
}, 60_000);

it("runs nothing of the change, however a check would load it, and says which checks that kept back", async () => {
  const { tree, change } = world();
  const ran = join(dirname(tree), "ran.txt");
  const evil = `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(ran)}, import.meta.url);\nexport const words = "theirs";\n`;
  const { scripts, ...rest } = JSON.parse(MAIN["package.json"]!);
  const head = change({
    "src/words.ts": evil,
    "src/later.ts": evil,
    "scripts/old-names.ts": evil,
    "package.json": JSON.stringify({
      ...rest,
      scripts: { ...scripts, preinstall: `touch ${ran}`, prepare: `touch ${ran}` },
    }),
  });
  const { passed, refused, notRun } = await checkVersion({ tree, head });

  expect(existsSync(ran) ? readFileSync(ran, "utf8") : "nothing ran").toBe("nothing ran");
  const kept = (file: string) => `it would run ${file}, and nothing of the change is run`;
  expect(notRun).toEqual([
    { check: "home-only", why: kept("src/later.ts") },
    { check: "limits", why: "it refuses main too, so it says nothing about the change" },
    { check: "old-names", why: kept("scripts/old-names.ts") },
    { check: "page-notes", why: kept("src/words.ts") },
    { check: "raw-words", why: kept("src/later.ts") },
    { check: "root-has", why: kept("src/later.ts") },
    {
      check: "typecheck",
      why: "the change edits package.json, and only main's packages are installed",
    },
  ]);
  expect(refused).toEqual([]);
  expect(passed).toEqual(["biome", "release-notes", "second-copies", "size-headroom"]);
}, 60_000);

// A typecheck told to write its output could write the change's code over main's packages, and a
// later check would then load it.
it("does not run the typecheck over a change to its settings", async () => {
  const { tree, change } = world();
  const head = change({ "tsconfig.json": '{"compilerOptions":{"outDir":"node_modules/yaml"}}\n' });
  const { notRun } = await checkVersion({ tree, head });
  expect(notRun.find(({ check }) => check === "typecheck")?.why).toBe(
    "the change edits tsconfig.json, which says what the typecheck writes and where",
  );
}, 60_000);

it("holds against a change what it breaks for a check, judging main by main's own files alone", async () => {
  const { tree, change } = world();
  // One check loads the file it deletes, and the typecheck builds the catalogs from its words.
  const head = change({ "docs/list.txt": "bad\n" }, ["src/words.ts"]);
  const { refused } = await checkVersion({ tree, head });
  const said = Object.fromEntries(refused.map((each) => [each.check, each.said]));
  expect(said["page-notes"]).toContain("Cannot find module");
  expect(said["second-copies"]).toBe("docs/list.txt: a page says bad");
  // Each time, the typecheck builds the catalogs only once no other check reads them.
  const turn = ["second-copies", "typecheck"];
  expect(readFileSync(join(tree, ".built/order"), "utf8").trim().split("\n")).toEqual([
    ...turn,
    ...turn,
  ]);
}, 60_000);

it("reads a file named like an option as a file", async () => {
  const { tree, change } = world();
  const head = change({ "--help": "", "src/later.ts": "var later = 1;\n" });
  const { refused } = await checkVersion({ tree, head });
  expect(refused).toContainEqual({ check: "biome", said: "src/later.ts" });
}, 60_000);

it("runs nothing for a version git cannot merge, and refuses one that brings its own packages or a link", async () => {
  const { tree, main, change } = world();
  const theirs = change({ "docs/page.md": "Theirs.\n" });
  const ours = change({ "docs/page.md": "Ours.\n" });
  git(tree, "checkout", "--quiet", "--detach", ours);
  expect(await checkVersion({ tree, head: theirs })).toEqual({
    head: theirs,
    main: ours,
    merges: false,
    passed: [],
    refused: [],
    notRun: [],
  });

  git(tree, "checkout", "--quiet", "--detach", main);
  const packages = change({ "scripts/node_modules/yaml/index.js": "" });
  await expect(checkVersion({ tree, head: packages })).rejects.toThrow("installed packages");
  git(tree, "checkout", "--quiet", "--detach", main);
  symlinkSync("../docs/page.md", join(tree, "src/link.ts"));
  git(tree, "add", "src/link.ts");
  git(tree, "commit", "--quiet", "-m", "fix: a link");
  const link = git(tree, "rev-parse", "HEAD");
  git(tree, "checkout", "--quiet", "--detach", main);
  await expect(checkVersion({ tree, head: link })).rejects.toThrow("a link");
});

it("names only scripts `pnpm check` still runs", () => {
  const { check } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts;
  expect(CHECKS.filter((name) => !check.includes(`node scripts/${name}.ts`))).toEqual([]);
});
