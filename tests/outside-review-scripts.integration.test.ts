import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { Objects } from "../scripts/intake/basics";
import { LOOKS } from "../scripts/intake/review/gate";
import { listTrial, outputsOf } from "../scripts/intake/review/list";
import type { GitHubReader } from "../scripts/intake/shadow/github.mjs";
import { nodeLoads } from "../scripts/node-imports.ts";
import { checked, facts, look, review, second } from "./helpers/outsideReview";
import { loadYamlFile, workflowString, workflowValue } from "./helpers/releaseWorkflows";
import { scratchDir } from "./helpers/scratchDirs";
import { AUTHOR, MAINTAINER } from "./helpers/turnWorld";

type Step = { name?: string; run?: string; with?: Record<string, unknown> };
const ROOT = resolve(import.meta.dirname, "..");
type Jobs = Record<
  string,
  { env?: Record<string, string>; strategy?: { matrix: Record<string, unknown> }; steps: Step[] }
>;
const jobsOf = (name: string) =>
  (loadYamlFile(`.github/workflows/${name}.yml`) as { jobs: Jobs }).jobs;
const jobs = jobsOf("outside-review");

/** Each project script a step names, in a `node` command or in github-script's own import. */
const scriptsOf = (step: Step): string[] =>
  `${step.run ?? ""}\n${step.with?.script ?? ""}`.match(/\bscripts\/[\w./-]+\.(?:ts|mjs)\b/g) ?? [];

/**
 * Stands in for the package registry: `npm install --prefix <folder> <name>@<version>` copies the
 * project's own installed package, at that version alone. Without `--prefix` it refuses, because the
 * real npm then resolves the checkout's whole package.json and ends in ERESOLVE.
 */
const NPM = String.raw`#!/bin/sh
set -e
prefix= spec=
while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) prefix="$2"; shift ;;
    install | -*) ;;
    *) spec="$1" ;;
  esac
  shift
done
if [ -z "$prefix" ]; then echo "npm error code ERESOLVE" >&2; exit 1; fi
name="$(echo "$spec" | sed 's/@[^@]*$//')"
version="$(echo "$spec" | sed 's/.*@//')"
if ! grep -qF "\"version\": \"$version\"" "$PROJECT_MODULES/$name/package.json"; then
  echo "the project does not install $spec" >&2
  exit 1
fi
mkdir -p "$prefix/node_modules/$name"
cp -RL "$PROJECT_MODULES/$name/." "$prefix/node_modules/$name/"
`;

// The intent is run 52568562279, the workflow's first: its list job installed nothing and ended with
// "Cannot find package '@toon-format/toon'", while every test ran beside a filled node_modules. So did
// intake-closing.yml's first run, 52723486256, in a job that installs nothing.
it.each(
  ["outside-review", "intake-closing"].flatMap((workflow) =>
    Object.entries(jobsOf(workflow)).map(([id, { steps }]) => ({ workflow, id, steps })),
  ),
)(
  "loads the scripts of $workflow's $id job with only what the job installed before them",
  ({ steps }) => {
    const temp = scratchDir("outside-review-job-");
    const checkout = join(temp, "checkout");
    const bin = join(temp, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "npm"), NPM);
    chmodSync(join(bin, "npm"), 0o755);
    const scripts = steps.flatMap(scriptsOf);
    for (const file of ["package.json", ...nodeLoads(ROOT, scripts).files])
      cpSync(join(ROOT, file), join(checkout, file));
    const run = (command: string, args: string[]) => {
      const { status, stderr } = spawnSync(command, args, {
        cwd: checkout,
        encoding: "utf8",
        env: {
          ...process.env,
          NODE_PATH: "",
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          PROJECT_MODULES: join(ROOT, "node_modules"),
          RUNNER_TEMP: temp,
        },
      });
      expect(status, `${args.at(-1)}\n${stderr}`).toBe(0);
    };

    expect(scripts).not.toEqual([]);
    for (const step of steps) {
      if (step.run?.includes("npm install")) run("bash", ["-eo", "pipefail", "-c", step.run]);
      for (const file of scriptsOf(step))
        run(process.execPath, [
          "--input-type=module",
          "--eval",
          "await import(process.argv[1])",
          pathToFileURL(join(checkout, file)).href,
        ]);
    }
  },
);

// INF-20364's approved plan scores the review "on versions the crew already answered". A change merged
// since is in today's main, so a reader given that main would find the answer there.
it("gives a trial's readers main and the change as they were, though main holds the change now", async () => {
  const repo = scratchDir("outside-review-trial-");
  const temp = scratchDir("outside-review-trial-out-");
  const git = (time: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-C", repo, "-c", "user.name=A", "-c", "user.email=a@example.com", ...args],
      {
        encoding: "utf8",
        env: { ...process.env, GIT_AUTHOR_DATE: time, GIT_COMMITTER_DATE: time },
      },
    ).trim();
  const commit = (time: string, wait: number) => {
    writeFileSync(join(repo, "reader.ts"), `export const WAIT = ${wait};\n`);
    git(time, "add", ".");
    git(time, "commit", "-qm", `wait ${wait}`);
    return git(time, "rev-parse", "HEAD");
  };
  const [filed, pushed, moment, answered] = [13, 14, 15, 16].map(
    (hour) => `2026-12-20T${hour}:00:00Z`,
  ) as [string, string, string, string];
  git(filed, "init", "-qb", "main");
  git(filed, "remote", "add", "origin", repo);
  const before = commit(filed, 60);
  git(pushed, "switch", "-qc", "change");
  const head = commit(pushed, 15);
  git(answered, "switch", "-q", "main");
  git(answered, "merge", "-q", "--no-ff", "-m", "merge", "change");

  const comment = (id: number, user: object, created_at: string, body: string) => ({
    id,
    node_id: `C${id}`,
    user,
    body,
    created_at,
    updated_at: created_at,
    author_association: user === MAINTAINER ? "OWNER" : "NONE",
  });
  const pull = {
    number: 50,
    node_id: "P50",
    user: AUTHOR,
    title: "fix: close an idle reader sooner",
    body: "It waits too long.",
    created_at: pushed,
    closed_at: answered,
    head: { sha: head },
  };
  const world: Record<string, unknown> = {
    [`/{repo}/commits/${head}`]: {
      author: AUTHOR,
      commit: { author: { email: "octo@octo-contributor.dev" } },
    },
    "/{repo}/pulls/50": pull,
    "/{repo}/pulls?state=all&per_page=100": [pull],
    "/{repo}/issues/50/comments?per_page=100": [
      comment(1, AUTHOR, pushed, "Ready for a look."),
      comment(2, MAINTAINER, answered, "Merged, thank you."),
    ],
    "/{repo}/issues/50/timeline?per_page=100": [
      { event: "labeled", created_at: answered, label: { name: "accepted" } },
    ],
  };
  const read = async (path: string) => (world[path] ?? []) as never;
  const list = (versions: string) =>
    listTrial({
      gh: { calls: 0, read, readAll: read } as GitHubReader,
      edits: async () => [],
      objects: new Objects(repo),
      project: "infinitary-labs/infinitary-apps",
      versions,
      room: 1,
      waits: "this run is full",
      out: temp,
    });
  const named = `50@${head}@first@${moment}`;
  const { picks, decided, waiting } = await list(`${named} ${named}`);
  expect(picks).toEqual([
    { index: 1, number: 50, head, key: `trial:${head}:first:${Date.parse(moment)}`, main: before },
  ]);
  expect(decided).toEqual([]);
  expect(waiting).toEqual([{ number: 50, why: "this run is full" }]);
  const text = readFileSync(join(temp, "material/1/text.txt"), "utf8");
  for (const held of [
    "-1| export const WAIT = 60;",
    "+1| export const WAIT = 15;",
    "Ready for a look.",
  ])
    expect(text).toContain(held);
  expect(text).not.toContain("Merged, thank you.");
  expect(JSON.parse(readFileSync(join(temp, "material/1/facts.json"), "utf8")).accepted).toBe(
    false,
  );

  // Each reader job as GitHub starts it for that pick: its matrix, its environment and its own steps,
  // with the agent's command answered by a stand-in that says which folder it was given.
  const reader = (id: string, versions: string, pick: object) => {
    const runner = scratchDir("outside-review-trial-runner-");
    writeFileSync(join(runner, "node"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$RUNNER_TEMP/given"\n');
    chmodSync(join(runner, "node"), 0o755);
    const job = jobs[id];
    const contexts = {
      matrix: { pick },
      inputs: { versions },
      needs: { list: { outputs: { attempt: "1" } } },
    };
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...Object.fromEntries(
        Object.entries(job?.env ?? {}).map(([name, value]) => [
          name,
          workflowString(value, contexts),
        ]),
      ),
      PATH: `${runner}${delimiter}${process.env.PATH}`,
      GITHUB_WORKSPACE: repo,
      RUNNER_TEMP: runner,
      GITHUB_ENV: join(runner, "env"),
    };
    const run = (step: Step | undefined, more: NodeJS.ProcessEnv = {}) =>
      spawnSync("bash", ["-eo", "pipefail", "-c", step?.run ?? "exit 1"], {
        cwd: repo,
        encoding: "utf8",
        env: { ...env, ...more },
      });
    const named = run(
      job?.steps.find(({ name }) => name === "Name the files of main the reader may open"),
    );
    if (named.status !== 0) return { refused: named.stdout };
    const [, files] = /^READER_FILES=(.*)$/m.exec(readFileSync(join(runner, "env"), "utf8")) ?? [];
    const agent = run(
      job?.steps.find((step) => step.run?.includes("agent.mjs --role")),
      { READER_FILES: files },
    );
    expect(agent.status, agent.stderr).toBe(0);
    const given = readFileSync(join(runner, "given"), "utf8").split("\n");
    return { opens: given[given.indexOf("--cwd") + 1] ?? "" };
  };
  const [, printed] = /^picks=(.*)$/m.exec(outputsOf(picks, decided)) ?? [];
  for (const id of ["review", "look", "second"]) {
    const [pick] = workflowValue(String(jobs[id]?.strategy?.matrix.pick), {
      needs: { list: { outputs: { picks: printed } } },
    }) as [{ index: number; number: number }];
    const started = reader(id, named, pick);
    expect(started.refused, id).toBeUndefined();
    const then = started.opens ?? "";
    expect(readdirSync(then), id).toEqual(["reader.ts"]);
    expect(readFileSync(join(then, "reader.ts"), "utf8"), id).toBe("export const WAIT = 60;\n");
    // A pick that lost its commit must not fall back to today's main, which holds the answer.
    const lost = { index: pick.index, number: pick.number };
    expect(reader(id, named, lost).refused, id).toContain("names no commit of main");
    // Any other run's reader opens the checkout.
    expect(reader(id, "", lost).opens, id).toBe(repo);
  }
});

// INF-20447's goal: "run the trial on main, posting nothing".
it.each([true, false])(
  "has something to post and to record only outside a trial (a trial: %s)",
  (trial) => {
    const folder = scratchDir("outside-review-trial-");
    const write = (path: string, value: unknown) =>
      writeFileSync(join(folder, path), JSON.stringify(value));
    for (const each of ["material/1", "answers"])
      mkdirSync(join(folder, each), { recursive: true });
    const { key, number } = facts();
    write("list.json", {
      trial,
      picks: [{ index: 1, number, key }],
      held: [],
      open: [number],
      read: {},
    });
    write("material/1/facts.json", facts());
    write("answers/checks-1.json", checked());
    write("answers/review-1.json", { review: review() });
    for (const role of LOOKS) write(`answers/look-${role}-1.json`, { look: look() });
    write("answers/second-1.json", { second: second() });
    const given = { list: "list.json", material: "material", answers: "answers", out: "out" };
    const { status, stderr } = spawnSync(
      process.execPath,
      [
        join(ROOT, "scripts/intake/review/gate.ts"),
        "decide",
        ...Object.entries(given).flatMap(([option, path]) => [`--${option}`, join(folder, path)]),
      ],
      {
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: join(folder, "output"), GITHUB_STEP_SUMMARY: "" },
      },
    );
    expect(status, stderr).toBe(0);
    const { decisions } = JSON.parse(readFileSync(join(folder, "out/decisions.json"), "utf8"));
    expect(decisions).toMatchObject([{ number, outcome: "pass" }]);
    expect(readFileSync(join(folder, "output"), "utf8")).toBe(`posts=${!trial}\n`);
    expect(existsSync(join(folder, "out/read.json"))).toBe(!trial);
  },
);
