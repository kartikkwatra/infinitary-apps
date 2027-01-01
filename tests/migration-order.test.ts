import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadConfigFromFile } from "vite";
import { expect, it } from "vitest";
import {
  completedOrder,
  nextOrder,
  ORDER_FILE,
  orderIn,
  orderText,
  STEPS_FOLDER,
} from "../scripts/migration-list.ts";
import { LIST_FILE, orderProblems } from "../scripts/migration-order.ts";
import { loadYamlFile } from "./helpers/releaseWorkflows.ts";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * INF-17172, the captain's pick to split the shared files most changes clash
 * on: a new migration is a file of its own, and "migrations keep their exact
 * order and numbers". A saved database knows a step by its place alone, so a
 * step on main keeps its place whatever a change or a batch brings.
 */

/** Every ordered pick of any number of `names`. */
function arrangements(names: readonly string[]): string[][] {
  return [
    [],
    ...names.flatMap((name) =>
      arrangements(names.filter((other) => other !== name)).map((rest) => [name, ...rest]),
    ),
  ];
}

const STEPS = ["card-facts", "rule-runbook", "task-stay", "watch-yes"];

// Every case up to four steps: main holds any of them in any order, and the
// file being rewritten names any of them, or a step that is gone, in any order.
it("keeps every step on main at its number, whatever the order file says, and adds each other step once", () => {
  const files = arrangements([...STEPS, "renamed-away"]);
  let cases = 0;
  const wrong: unknown[] = [];
  for (const released of arrangements(STEPS))
    for (const current of files) {
      const order = nextOrder(released, current, STEPS);
      const kept = released.every((name, at) => order[at] === name);
      const each = order.length === STEPS.length && STEPS.every((name) => order.includes(name));
      if (!kept || !each) wrong.push({ released, current, order });
      // The check passes exactly the files a database that ran main's steps can take.
      const takes =
        released.every((name, at) => current[at] === name) &&
        [...current].sort().join() === STEPS.join();
      if ((orderProblems(released, current, STEPS).length === 0) !== takes)
        wrong.push({ released, current, takes });
      cases += 1;
    }
  expect(wrong.slice(0, 3)).toEqual([]);
  // 65 orders of main's steps by 326 order files.
  expect(cases).toBe(21_190);
});

// INF-24094: a run reads the list its batch would write. Every version of up to four steps, whose list starts with
// main's steps as main orders them, since a combine takes the file whole from main or from the batch.
it("completes a version's order as its batch will, and leaves one that names each step once alone", () => {
  let cases = 0;
  const wrong: unknown[] = [];
  for (const released of arrangements(STEPS))
    for (const since of arrangements(
      [...STEPS, "renamed-away"].filter((name) => !released.includes(name)),
    )) {
      const current = [...released, ...since];
      const read = completedOrder(current, STEPS);
      const whole = [...current].sort().join() === STEPS.join();
      if (whole !== (read === undefined)) wrong.push({ released, current, read });
      const batch = nextOrder(released, current, STEPS);
      if ((read ?? current).join() !== batch.join()) wrong.push({ released, current, read, batch });
      cases += 1;
    }
  expect(wrong.slice(0, 3)).toEqual([]);
  // Main's 65 orders, each with every order of any names it does not hold: 326 + 4*65 + 12*16 + 24*5 + 24*2.
  expect(cases).toBe(946);
});

function project() {
  const dir = scratchDir("infinitary-migration-order-");
  const root = join(dir, "work");
  mkdirSync(root);
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@localhost", ...args], {
      cwd: root,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const step = (name: string) =>
    write(
      `${STEPS_FOLDER}/${name}.ts`,
      'import type { Migration } from "../migration";\n\nexport const migration: Migration = "SELECT 1";\n',
    );
  const list = (...entries: string[]) =>
    write(
      LIST_FILE,
      `export const MIGRATIONS: readonly Migration[] = [\n${entries.map((entry) => `  ${entry},\n`).join("")}];\n`,
    );
  const run = (cwd: string, args: string[], released?: string) => {
    const ran = spawnSync(process.execPath, [resolve("scripts/migration-order.ts"), ...args], {
      cwd,
      env: { ...env, ...(released ? { RELEASED_MIGRATIONS_AT: released } : {}) },
      encoding: "utf8",
    });
    return { ok: ran.status === 0, said: ran.stdout + ran.stderr };
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  list("addTaskPin", "addJobEnds", "...MIGRATION_STEPS");
  write(ORDER_FILE, "");
  write(`${STEPS_FOLDER}/README.md`, "# Migration steps\n");
  commit("the folder");
  return { dir, root, env, git, step, list, run, commit };
}

it("puts a batch's older change after the step main released meanwhile, from a checkout of one commit", () => {
  const { dir, root, env, git, step, run, commit } = project();

  // Its name sorts first and its branch never saw main's newer step.
  git("switch", "-q", "-c", "older");
  step("add-task-stay");
  expect(run(root, ["--write"]).ok).toBe(true);
  commit("feat(moves): number each stay of a task");
  git("switch", "-q", "main");
  step("watch-read-yes");
  expect(run(root, ["--write"]).ok).toBe(true);
  const main = commit("feat(automation): watch an answer");

  git("switch", "-q", "-c", "infinitary-batch/one");
  // The order file is the one clash, and the worst copy of it is the change's own.
  expect(() => git("merge", "-q", "--no-edit", "older")).toThrow();
  expect(git("diff", "--name-only", "--diff-filter=U")).toBe(ORDER_FILE);
  git("checkout", "-q", "--theirs", "--", ORDER_FILE);
  commit("the batch");

  const batch = join(dir, "batch");
  execFileSync(
    "git",
    ["clone", "-q", "--depth=1", "--branch=infinitary-batch/one", `file://${root}`, batch],
    { env },
  );
  const unread = run(batch, ["--write"], main);
  expect(unread.ok, unread.said).toBe(false);

  // The batch's first job fetches main itself, before it writes and then checks the order.
  const { steps } = (
    loadYamlFile(".github/workflows/batch-checks.yml") as {
      jobs: { regenerate: { steps: { run?: string }[] } };
    }
  ).jobs.regenerate;
  const at = (words: string) => steps.findIndex((candidate) => candidate.run?.includes(words));
  const fetch = at("RELEASED_MIGRATIONS_AT=");
  expect(fetch).toBeGreaterThanOrEqual(0);
  expect(at("scripts/batch-regenerate.ts")).toBeGreaterThan(fetch);
  expect(at("node scripts/migration-order.ts")).toBeGreaterThan(at("scripts/batch-regenerate.ts"));
  const named = join(dir, "github-env");
  execFileSync("bash", ["-e", "-c", steps[fetch]?.run ?? "false"], {
    cwd: batch,
    env: { ...env, TOKEN: "token", GITHUB_SERVER_URL: "https://localhost", GITHUB_ENV: named },
    stdio: "ignore",
  });
  expect(readFileSync(named, "utf8").trim()).toBe(`RELEASED_MIGRATIONS_AT=${main}`);

  const stale = run(batch, [], main);
  expect(stale.ok).toBe(false);
  expect(stale.said).toContain("main's steps no longer come first");
  expect(run(batch, ["--write"], main).ok).toBe(true);
  expect(orderIn(readFileSync(join(batch, ORDER_FILE), "utf8"))).toEqual([
    "watch-read-yes",
    "add-task-stay",
  ]);
  expect(run(batch, [], main).ok).toBe(true);
});

/** A checkout whose folder holds one step its order file misses, with everything else the project's own. */
function versionMissingAStep() {
  const root = scratchDir("infinitary-stale-order-");
  const copied = [STEPS_FOLDER, ORDER_FILE, "vitest.config.ts", "electron.vite.config.ts"];
  const lay = (folder: string) => {
    mkdirSync(join(root, folder), { recursive: true });
    for (const name of readdirSync(resolve(folder))) {
      const path = join(folder, name).replaceAll("\\", "/");
      if (copied.includes(path)) cpSync(resolve(path), join(root, path), { recursive: true });
      else if (copied.some((file) => file.startsWith(`${path}/`))) lay(path);
      else symlinkSync(resolve(path), join(root, path));
    }
  };
  lay(".");
  const file = join(root, ORDER_FILE);
  const whole = readFileSync(file, "utf8");
  const steps = orderIn(whole);
  writeFileSync(file, orderText(steps.slice(0, -1)));
  return { root, whole, now: () => readFileSync(file, "utf8") };
}

// INF-24094: practice version 4d243f70a93c held a step's file and not its line, so 31 of the 33 tests in
// src/core/core.boot.test.ts failed on every branch built on it, and the app built from one stopped at start.
// Loading one config takes 2 to 3 s of processor time, so each has 15 s (docs/test-cohorts.md).
it.each(["vitest.config.ts", "electron.vite.config.ts"])(
  "writes the step a version's order misses before %s's run reads the core",
  async (config) => {
    const { root, whole, now } = versionMissingAStep();
    expect(now()).not.toBe(whole);
    await loadConfigFromFile(
      { command: "build", mode: "production" },
      join(root, config),
      root,
      "silent",
    );
    expect(now()).toBe(whole);
  },
  15_000,
);

it("refuses a new, lost or moved entry in the list ahead of the steps, and a released step that is gone", () => {
  const { root, git, step, list, run, commit } = project();
  step("watch-read-yes");
  expect(run(root, ["--write"]).ok).toBe(true);
  const main = commit("main");

  list("addTaskPin", "addJobEnds", "addTaskStays", "...MIGRATION_STEPS");
  expect(run(root, [], main).said).toContain(`put a new migration in a file in ${STEPS_FOLDER}/`);
  list("addTaskPin", "addJobEnds", "...MIGRATION_STEPS", "addTaskStays");
  expect(run(root, [], main).said).toContain("is the last entry of MIGRATIONS");
  list("addJobEnds", "addTaskPin", "...MIGRATION_STEPS");
  expect(run(root, [], main).said).toContain("entry 1 of MIGRATIONS is not where main has it");
  // A function renamed in place keeps its number.
  list("addTaskPin", "addEndedJobs", "...MIGRATION_STEPS");
  expect(run(root, [], main).ok).toBe(true);

  git("mv", `${STEPS_FOLDER}/watch-read-yes.ts`, `${STEPS_FOLDER}/watch-yes.ts`);
  const renamed = run(root, ["--write"], main);
  expect(renamed.ok).toBe(false);
  expect(renamed.said).toContain("watch-read-yes.ts is on main and gone here");
});
