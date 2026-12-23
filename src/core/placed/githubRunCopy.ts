import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  githubRunsOf,
  PROJECT_FILE_MAX_BYTES,
  PROJECT_GITHUB_RUNS_PATH,
  type ProjectGithubRun,
} from "@shared/projectFiles";
import { parse } from "yaml";
import { workingCopyTop } from "../axi/ownPlace";
import { APP_GIT_EMAIL, APP_GIT_NAME, git } from "../workspace/git";

/**
 * What a run sent to GitHub reads of the task's working copy
 * (docs/heavy-runs.md, "Running on GitHub"): the listed runs, a commit of the
 * copy as it stands, and whether that commit is safe to push and dispatch.
 */

export type ListedRuns = {
  top: string;
  runs: ProjectGithubRun[];
  /** Folders whose new, untracked files the commit takes; any other new file keeps the run here. */
  sources: string[];
};

/**
 * The runs the working copy at `cwd` lists, read as checked out. Only at the
 * copy's top, where the workflow runs the same words.
 */
export async function listedGithubRuns(cwd: string): Promise<ListedRuns | undefined> {
  const top = await workingCopyTop(cwd);
  if (!top || resolve(cwd) !== top) return undefined;
  const path = join(top, PROJECT_GITHUB_RUNS_PATH);
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > PROJECT_FILE_MAX_BYTES) return undefined;
    const file = githubRunsOf(await readFile(path, "utf8"));
    if (!file?.runs.length) return undefined;
    return { top, runs: file.runs, sources: file.sources ?? [] };
  } catch {
    return undefined;
  }
}

/**
 * The wrapper's lines: the copy's top, then each run's name and words, tab
 * separated. A word or name the wrapper's shell could not compare exactly is
 * left out, so its run stays here.
 */
export function listedLines(listed: ListedRuns): string {
  const plain = /^[^\s\p{Cc}]+$/u;
  const rows = listed.runs.flatMap(({ name, argv }) =>
    !/\p{Cc}/u.test(name) && argv.every((word) => plain.test(word))
      ? [`${name}\t${argv.join(" ")}`]
      : [],
  );
  return rows.length ? `${[listed.top, ...rows].join("\n")}\n` : "";
}

export type CopyCommit = { commit: string; tree: string };

/**
 * The working copy as a commit on top of its checked-out version, built in a
 * copy of its index so the task's own index and files never change. Ignored
 * files never enter it; new files outside `sources` are named instead.
 */
export async function snapshotCommit(
  top: string,
  sources: readonly string[],
): Promise<CopyCommit | { outside: string[] }> {
  const folder = await mkdtemp(join(tmpdir(), "infinitary-github-run-"));
  try {
    const index = join(folder, "index");
    await copyFile(resolve(top, await git(top, ["rev-parse", "--git-path", "index"])), index);
    const env = {
      GIT_INDEX_FILE: index,
      GIT_AUTHOR_NAME: APP_GIT_NAME,
      GIT_AUTHOR_EMAIL: APP_GIT_EMAIL,
      GIT_COMMITTER_NAME: APP_GIT_NAME,
      GIT_COMMITTER_EMAIL: APP_GIT_EMAIL,
    };
    const untracked = (
      await git(top, ["ls-files", "-z", "--others", "--exclude-standard"], { env, trim: false })
    )
      .split("\0")
      .filter(Boolean);
    const inSources = (path: string) =>
      sources.some((source) => path.startsWith(`${source.replace(/\/+$/, "")}/`));
    const outside = untracked.filter((path) => !inSources(path));
    if (outside.length) return { outside };
    await git(top, ["add", "-u", "--", "."], { env });
    if (untracked.length)
      await git(
        top,
        ["--literal-pathspecs", "add", "--pathspec-from-file=-", "--pathspec-file-nul"],
        { env, input: untracked.join("\0") },
      );
    const tree = await git(top, ["write-tree"], { env });
    // i18n-exempt: the message of a commit that lives only on the run's branch
    const commit = await git(top, ["commit-tree", tree, "-p", "HEAD", "-m", "Run tests"], { env });
    return { commit, tree };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export type TestWorkflow = {
  file: string;
  /** The dispatch input that takes the run's name; none for a workflow that runs one thing. */
  input?: string;
  timeoutMinutes: number;
};

/** GitHub's own limit on a job that sets none. */
const JOB_DEFAULT_MINUTES = 360;
export const RUN_BRANCH_PREFIX = "tmp/run-";

/** A workflow's `on:`, as event names each with what it nests; none when it cannot be read. */
function triggersOf(text: string): Map<string, unknown> | undefined {
  let on: unknown;
  try {
    on = (parse(text, { merge: true }) as { on?: unknown } | null)?.on;
  } catch {
    return undefined;
  }
  if (typeof on === "string") return new Map([[on, null]]);
  if (Array.isArray(on))
    return on.every((event) => typeof event === "string")
      ? new Map(on.map((event) => [event, null]))
      : undefined;
  return on && typeof on === "object" ? new Map(Object.entries(on)) : undefined;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Whether a `branches` filter names only branches no run branch is. */
function keepsOffRunBranches(branches: unknown): boolean {
  const names = [branches].flat();
  return (
    names.length > 0 &&
    names.every(
      (name) =>
        typeof name === "string" &&
        !/[*?+[\]!{}&]/.test(name) &&
        !name.startsWith(RUN_BRANCH_PREFIX),
    )
  );
}

/**
 * Whether pushing, running or deleting a temporary run branch could start this
 * workflow, such as a release. Read strictly: anything unclear answers yes.
 */
export function startsOnRunBranch(text: string): boolean {
  const triggers = triggersOf(text);
  if (!triggers?.size) return true;
  return [...triggers].some(([event, filters]) => {
    if (event === "create" || event === "delete") return true;
    // Runs after another workflow, the test workflow on a run branch included.
    if (event === "workflow_run") return !keepsOffRunBranches(record(filters)?.branches);
    if (event !== "push") return !/^[a-z_]+$/.test(event);
    const push = record(filters);
    if (!push) return true;
    if (push.branches !== undefined) return !keepsOffRunBranches(push.branches);
    // Only tag filters: a branch push starts nothing.
    const keys = Object.keys(push);
    return !(keys.length > 0 && keys.every((key) => key.startsWith("tags")));
  });
}

/**
 * The workflow `commit` runs a listed test with: the one naming the list
 * file and dispatched by hand, or why there is none. `base` is the default
 * branch on origin: GitHub dispatches no workflow that branch lacks.
 */
export async function testWorkflow(
  top: string,
  base: string,
  commit: string,
): Promise<TestWorkflow | { why: string }> {
  const github = (version: string) =>
    git(top, ["rev-parse", "--verify", "--quiet", `${version}:.github`]).catch(() => undefined);
  if ((await github(base)) !== (await github(commit)))
    // i18n-exempt: served to the crewmate by the load command
    return { why: "this copy's .github folder differs from the default branch on origin" };
  const listed = await git(top, ["ls-tree", "--name-only", commit, "--", ".github/workflows/"]);
  const found: TestWorkflow[] = [];
  for (const path of listed.split("\n").filter((path) => /\.ya?ml$/.test(path))) {
    const text = await git(top, ["cat-file", "blob", `${commit}:${path}`], { trim: false });
    if (startsOnRunBranch(text))
      // i18n-exempt: served to the crewmate by the load command
      return { why: `${path} could start on a ${RUN_BRANCH_PREFIX} branch` };
    const triggers = triggersOf(text);
    if (!text.includes(PROJECT_GITHUB_RUNS_PATH) || !triggers?.has("workflow_dispatch")) continue;
    // The first input takes the run's name.
    const [input] = Object.keys(
      record(record(triggers.get("workflow_dispatch"))?.inputs) ?? {},
    );
    const limits = [...text.matchAll(/^\s*timeout-minutes:\s*(\d+)/gm)].map((one) =>
      Number(one[1]),
    );
    found.push({
      file: path.slice(".github/workflows/".length),
      ...(input ? { input } : {}),
      timeoutMinutes: limits.length ? Math.max(...limits) : JOB_DEFAULT_MINUTES,
    });
  }
  const [only, ...more] = found;
  if (only && more.length === 0) return only;
  return {
    // i18n-exempt: served to the crewmate by the load command
    why: `the default branch on origin needs exactly one workflow_dispatch workflow naming ${PROJECT_GITHUB_RUNS_PATH}`,
  };
}
