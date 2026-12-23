import { copyFile, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  githubRunsOf,
  PROJECT_FILE_MAX_BYTES,
  PROJECT_GITHUB_RUNS_PATH,
  type ProjectGithubRun,
  projectGithubRunsFileSchema,
} from "@shared/projectFiles";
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
    const text = await readFile(path, "utf8");
    const runs = githubRunsOf(text);
    if (runs.length === 0) return undefined;
    const { sources = [] } = projectGithubRunsFileSchema.parse(JSON.parse(text));
    return { top, runs, sources };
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
 * files never enter it; a new file outside `sources` answers none.
 */
export async function snapshotCommit(
  top: string,
  sources: readonly string[],
): Promise<CopyCommit | undefined> {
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
    if (!untracked.every(inSources)) return undefined;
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

type Block = { line: string; indent: number }[];

function blockLines(text: string): Block {
  return text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "").trimEnd())
    .filter((line) => line.trim() !== "")
    .map((line) => ({ line: line.trim(), indent: line.length - line.trimStart().length }));
}

/** The lines nested under `lines[at]`; a list may sit at its key's own indent. */
function under(lines: Block, at: number): Block {
  const indent = lines[at]?.indent ?? 0;
  const out: Block = [];
  for (const next of lines.slice(at + 1)) {
    if (next.indent > indent || (next.indent === indent && next.line.startsWith("-")))
      out.push(next);
    else break;
  }
  return out;
}

/** Each key or list entry at the block's own level, with what follows its colon and what it nests. */
function entries(lines: Block): { key: string; value: string; nested: Block }[] {
  const level = Math.min(...lines.map((line) => line.indent));
  return lines.flatMap((line, at) => {
    if (line.indent !== level) return [];
    const match = /^(?:-\s*)?["']?([A-Za-z0-9_.-]+)["']?\s*(?::\s*(.*))?$/.exec(line.line);
    return match?.[1]
      ? [{ key: match[1], value: match[2] ?? "", nested: under(lines, at) }]
      : [{ key: line.line, value: "", nested: [] }];
  });
}

/**
 * Whether pushing or deleting a temporary run branch could start this
 * workflow, such as a release. Read strictly: anything unclear answers yes.
 */
export function startsOnRunBranch(text: string): boolean {
  const lines = blockLines(text);
  const at = lines.findIndex((line) => line.indent === 0 && /^["']?on["']?\s*:/.test(line.line));
  const head = lines[at];
  if (!head) return true;
  const inline = head.line.slice(head.line.indexOf(":") + 1).trim();
  if (inline) return /\b(push|create|delete)\b|[{&*]/.test(inline);
  const nested = under(lines, at);
  if (nested.length === 0) return true;
  return entries(nested).some(({ key, value, nested }) => {
    if (key === "create" || key === "delete") return true;
    if (key !== "push") return !/^[a-z_]+$/.test(key);
    if (value) return true;
    const filters = nested.length ? entries(nested) : [];
    const branches = filters.find((filter) => filter.key === "branches");
    // Only tag filters: a branch push starts nothing.
    if (!branches)
      return !(filters.length > 0 && filters.every((filter) => filter.key.startsWith("tags")));
    const flow = /^\[(.*)\]$/.exec(branches.value)?.[1];
    const names = (
      flow !== undefined
        ? flow.split(",")
        : branches.nested.map((line) => line.line.replace(/^-\s*/, ""))
    ).map((name) => name.trim().replace(/^["']|["']$/g, ""));
    return (
      names.length === 0 ||
      names.some((name) => /[*?+[\]!{}&]/.test(name) || name.startsWith(RUN_BRANCH_PREFIX))
    );
  });
}

/** The first `workflow_dispatch` input's name. */
function dispatchInput(text: string): string | undefined {
  const lines = blockLines(text);
  const dispatch = lines.findIndex((line) => line.line.startsWith("workflow_dispatch:"));
  if (dispatch < 0) return undefined;
  const nested = under(lines, dispatch);
  const inputs = nested.findIndex((line) => line.line === "inputs:");
  const names = inputs < 0 ? [] : under(nested, inputs);
  return names.length ? entries(names)[0]?.key : undefined;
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
    if (!text.includes(PROJECT_GITHUB_RUNS_PATH) || !/^\s*workflow_dispatch\s*:/m.test(text))
      continue;
    const input = dispatchInput(text);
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
