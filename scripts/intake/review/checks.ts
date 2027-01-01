/**
 * What main's own checks say of one outside pull request's version, for the readers of GitHub's
 * review (docs/outside-intake.md, "Reviewed on GitHub"). A reader cannot run anything, and half of
 * what a person finds in a change is a line one of these checks prints.
 *
 *   node scripts/intake/review/checks.ts --tree <folder> --head <commit> --out <file>
 *     `tree` is a checkout of the main to compare with, its packages installed from main's own
 *     lockfile, with no install script run and no key, before this lays the change over it.
 *
 * It merges the version into main with git alone, writes the merged files over the checkout and runs
 * `CHECKS` there. The change's files are only ever data: ./load-guard.mjs refuses to load one as
 * code, and a check that asks for one is reported as not run. A check that refuses main as well says
 * nothing about the change.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { eachOf, Objects } from "../basics.ts";

/**
 * The scripts of `pnpm check` that only read files. The others load the app itself to compare what
 * it generates, or judge generated files, which the maintainers write again at the merge.
 */
export const CHECKS = [
  "agent-memory",
  "frame-addresses",
  "home-only",
  "limits",
  "lint-e2e-frames",
  "locale-formats",
  "logical-css",
  "main-thread-waits",
  "migration-order",
  "node-imports",
  "old-names",
  "page-notes",
  "panel-reads",
  "phone-owner-witnesses",
  "phone-part-owners",
  "phone-raw-words",
  "phone-taps",
  "raw-words",
  "reflow-docs",
  "root-has",
  "scroll-bars",
  "second-copies",
  "timeline-readers",
] as const;

export type Checked = {
  head: string;
  main: string;
  /** Whether git merges the version into main by itself; nothing runs when it does not. */
  merges: boolean;
  passed: string[];
  /** Each check that refuses the change and not main, with what it printed. */
  refused: { check: string; said: string }[];
  notRun: { check: string; why: string }[];
};

type Check = { name: string; command: string[]; needsCommits?: boolean };
type Ran = { ok: boolean; said: string; loads: string[]; late: boolean };

const PRELOAD = pathToFileURL(fileURLToPath(new URL("./load-guard.mjs", import.meta.url))).href;
const MOST_SAID = 6_000;
const CHECK_TIMEOUT_MS = 6 * 60_000;
/** Files that choose the packages: with other packages than main's installed, the types cannot be judged. */
const PACKAGES = /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.npmrc|\.pnpmfile\.[cm]?js)$/;
/** The typecheck's own settings say where it writes compiled code, so a change to one could have it write a stranger's into the packages. */
const TYPE_SETTINGS = /(^|\/)tsconfig[^/]*\.json$/;

/** The start and end of what a check printed, without colors or the runner's own folder. */
export function trimmed(said: string, folders: readonly string[]): string {
  let text = stripVTControlCharacters(said);
  for (const folder of folders) text = text.replaceAll(`${folder}/`, "").replaceAll(folder, ".");
  text = text.trim();
  return text.length <= MOST_SAID ? text : `${text.slice(0, MOST_SAID / 2)}\n(…)\n${text.slice(-MOST_SAID / 2)}`;
}

/** The checks to run on this main: a script it does not name yet, or no longer, is left out. */
export function checksOf(check: string, { main, files }: { main: string; files: readonly string[] }): Check[] {
  const known = new Set<string>(CHECKS);
  // `pnpm check` names each as `node scripts/<name>.ts` with its flags (scripts/check.ts).
  const lints = [...check.matchAll(/\bnode scripts\/([\w-]+)\.ts((?: --[\w-]+)*)/g)].flatMap(([, name = "", flags = ""]) =>
    known.has(name) ? [{ name, command: ["node", `scripts/${name}.ts`, ...flags.split(" ").filter(Boolean)] }] : [],
  );
  return [
    ...lints,
    { name: "biome", command: ["node_modules/.bin/biome", "check", "--diagnostic-level=error", "--colors=off", "--no-errors-on-unmatched", "--files-ignore-unknown=true", "--", ...files] },
    { name: "size-headroom", command: ["node", "scripts/file-sizes.ts", "--headroom", "--base", main] },
    { name: "release-notes", command: ["node", "scripts/release-notes.ts", "change", "--base", main], needsCommits: true },
    { name: "typecheck", command: ["node", "scripts/typecheck.ts", "--noEmit"] },
  ];
}

/** Runs one check in `tree` with nothing of this job's environment, and says which of the change's files it asked to load. */
function run({ command: [program = "", ...args] }: Check, { tree, home, main, written }: { tree: string; home: string; main: string; written: readonly string[] }): Promise<Ran> {
  const folder = mkdtempSync(join(home, "check-"));
  const [guard, refusals] = [join(folder, "guard.json"), join(folder, "refusals.txt")];
  writeFileSync(refusals, "");
  writeFileSync(guard, JSON.stringify({ written, refusals }));
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: folder, LANG: "C.UTF-8", CHANGE_BASE: main, GIT_TERMINAL_PROMPT: "0", INTAKE_LOAD_GUARD: guard, NODE_OPTIONS: `--import=${PRELOAD}` };
  return new Promise((done) => {
    // A group of its own, so the time limit ends what the check started too.
    const child = spawn(program, args, { cwd: tree, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let said = "";
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    }, CHECK_TIMEOUT_MS);
    const ends = (ok: boolean) => {
      clearTimeout(timer);
      const loads = readFileSync(refusals, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string);
      done({ ok, said: trimmed(said, [folder, tree]), loads, late });
    };
    child.stdout.on("data", (chunk) => (said += chunk));
    child.stderr.on("data", (chunk) => (said += chunk));
    child.on("error", (error) => {
      said += error.message;
      ends(false);
    });
    child.on("close", (code) => ends(code === 0));
  });
}

/** Runs main's checks over `head` merged into the main that `tree` is checked out at. */
export async function checkVersion(version: { tree: string; head: string }): Promise<Checked> {
  const home = mkdtempSync(join(tmpdir(), "outside-checks-"));
  try {
    return await checkIn(home, version);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function checkIn(home: string, { tree: folder, head }: { tree: string; head: string }): Promise<Checked> {
  const tree = realpathSync(folder);
  const git = new Objects(tree);
  const main = (await git.read("rev-parse", "HEAD")).trim();
  const found: Checked = { head, main, merges: true, passed: [], refused: [], notRun: [] };
  // git answers 1 for a merge that needs a person.
  const merge = await git.run(["merge-tree", "--write-tree", "--name-only", main, head]);
  if (merge.code !== 0) return { ...found, merges: false };
  const merged = (merge.out.split("\n")[0] as string).trim();
  const changes = await git.changes(main, merged);
  const paths = changes.map((file) => file.path);
  if (changes.some(({ mode, status }) => status !== "D" && !mode.startsWith("100"))) throw new Error("it holds a link or a submodule");
  // Git takes a path under node_modules, and Node would load it in place of the installed package.
  if (paths.some((path) => path.split("/").some((part) => [".git", "node_modules"].includes(part.toLowerCase())))) throw new Error("it writes into a folder of installed packages");

  const who = ["-c", "user.name=checks", "-c", "user.email=checks@localhost"];
  const commit = (await git.read(...who, "commit-tree", merged, "-p", main, "-p", head, "-m", "chore: merge the version into main")).trim();
  const written = paths.map((path) => join(tree, path));
  const { check } = JSON.parse(await git.read("show", `${main}:package.json`)).scripts as { check: string };
  const present = changes.filter((file) => file.status !== "D").map((file) => file.path);
  const packages = paths.filter((path) => PACKAGES.test(path));
  const settings = paths.filter((path) => TYPE_SETTINGS.test(path));
  const at = { tree, home, main, written };
  // Of main alone every file is main's own.
  const atMain = { ...at, written: [] };
  // Some checks compare with the branch they know as main.
  await git.read("update-ref", "refs/remotes/origin/main", main);
  const lay = (version: string) => git.read("-c", "core.hooksPath=/dev/null", "checkout", "--quiet", "--force", "--detach", version);
  const failed: { check: Check; said: string }[] = [];
  // Some checks load the word catalogs' modules, which are built and never committed: main's own, while none of the change is here.
  const buildCatalogs = async () => {
    const built = await run({ name: "messages", command: ["node", "scripts/generate-messages.ts", "--compiled"] }, atMain);
    if (!built.ok) throw new Error("main's word catalogs could not be built");
  };
  // The typecheck writes those modules again while other checks load them, so it runs after them.
  const inTurn = async <T>(rows: readonly T[], named: (row: T) => string, work: (row: T) => Promise<void>) => {
    await eachOf(rows.filter((row) => named(row) !== "typecheck"), work);
    await eachOf(rows.filter((row) => named(row) === "typecheck"), work);
  };
  await buildCatalogs();
  await lay(commit);
  const judge = async (each: Check): Promise<void> => {
    const { name } = each;
    if (name === "typecheck" && packages.length > 0) {
      found.notRun.push({ check: name, why: `the change edits ${packages.join(", ")}, and only main's packages are installed` });
      return;
    }
    if (name === "typecheck" && settings.length > 0) {
      found.notRun.push({ check: name, why: `the change edits ${settings.join(", ")}, which says what the typecheck writes and where` });
      return;
    }
    const { ok, said, loads, late } = await run(each, at);
    if (loads.length > 0) found.notRun.push({ check: name, why: `it would run ${loads[0]?.startsWith(tree) ? (loads[0] as string).slice(tree.length + 1) : (loads[0] as string)}, and nothing of the change is run` });
    else if (late) found.notRun.push({ check: name, why: "it did not end in time" });
    else if (ok) found.passed.push(name);
    else failed.push({ check: each, said });
  };
  await inTurn(checksOf(check, { main, files: present }), (each) => each.name, judge);
  await lay(main);
  await buildCatalogs();
  await inTurn(failed, (each) => each.check.name, async ({ check: each, said }) => {
    // Of main alone there is no commit to judge.
    const { ok } = each.needsCommits ? { ok: true } : await run(each, atMain);
    if (ok) found.refused.push({ check: each.name, said });
    else found.notRun.push({ check: each.name, why: "it refuses main too, so it says nothing about the change" });
  });
  const inOrder = <T>(rows: T[], name: (row: T) => string) => rows.toSorted((a, b) => name(a).localeCompare(name(b)));
  return { ...found, passed: found.passed.toSorted(), refused: inOrder(found.refused, (each) => each.check), notRun: inOrder(found.notRun, (each) => each.check) };
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { tree: { type: "string" }, head: { type: "string" }, out: { type: "string" } } });
  if (!values.tree || !values.head || !values.out) throw new Error("usage: node scripts/intake/review/checks.ts --tree <folder> --head <commit> --out <file>");
  const checked = await checkVersion({ tree: values.tree, head: values.head });
  writeFileSync(values.out, `${JSON.stringify(checked, null, 2)}\n`);
  // Names only: what a check printed can quote the change.
  console.log(checked.merges ? `${checked.passed.length} checks passed; refused: ${checked.refused.map((each) => each.check).join(", ") || "none"}; not run: ${checked.notRun.map((each) => each.check).join(", ") || "none"}.` : "It does not merge into main by itself, so nothing ran.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
