/**
 * The source of an Android build that replaces a crashed one: the crashed build's own source plus named fixes that are
 * already on main (docs/android/release-steps.md, "Build the fix on the build people have").
 *
 *   node scripts/android-fix-source.ts make android-v0.3.0 <commit on main>...
 *       makes the source from the clone's own android-v tags and origin/main, and prints how to push and request it
 *   ANDROID_VERSION=0.3.1 SOURCE=<commit> GITHUB_SHA=<main> node scripts/android-fix-source.ts check
 *       android-release.yml's check before anything is built: lists the starting build and each added commit, or refuses
 *   SOURCE=<commit> GITHUB_REPOSITORY=owner/name GITHUB_TOKEN=... node scripts/android-fix-source.ts lane
 *       runs the source's own Android checks on its branch and waits for them
 *
 * A source is only as good as what anyone can recompute from main: `check` applies each named commit again and compares
 * the whole tree, down to a commit main holds, so neither a hand-made commit nor a hand-made tag reaches the upload key.
 * Plain Node type stripping, no install.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { readGitHub } from "./phone-order.ts";
import { releaseVersion } from "./phone-release.ts";

type Environment = Record<string, string | undefined>;
type Answer = { status: number; out: string };

const COMMIT = /^[a-f0-9]{40}$/;
const TAG = /^android-v\d+\.\d+\.\d+$/;

/**
 * Git in `cwd`, read the same on every computer: a person's own merge settings, or a replaced object, would give the
 * crew's computer and GitHub's two different trees for one fix.
 */
function gitIn(cwd: string) {
  const pinned = ["-c", "merge.renames=true", "-c", "merge.renameLimit=7000", "-c", "merge.directoryRenames=conflict"];
  const run = (args: string[], more: { env?: Environment; input?: string } = {}): Answer => {
    try {
      const out = execFileSync("git", [...pinned, ...args], {
        cwd, encoding: "utf8", input: more.input ?? "", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...more.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1" },
      });
      return { status: 0, out };
    } catch (error) {
      const failed = error as { status?: number | null; stdout?: string; stderr?: string };
      // Status 1 is an answer: a merge that conflicts, or a commit that is no ancestor.
      if (failed.status === 1) return { status: 1, out: failed.stdout ?? "" };
      throw new Error(`git ${args[0]} failed: ${failed.stderr?.trim() || String(error)}`);
    }
  };
  return { run, read: (...args: string[]) => run(args).out.trim() };
}
type Git = ReturnType<typeof gitIn>;

const onMain = (git: Git, commit: string, main: string) => git.run(["merge-base", "--is-ancestor", commit, main]).status === 0;
const parentsOf = (git: Git, commit: string) => git.read("rev-list", "--parents", "-n", "1", commit).split(" ").slice(1);
const treeOf = (git: Git, commit: string) => git.read("rev-parse", "--verify", `${commit}^{tree}`);
const subjectOf = (git: Git, commit: string) => git.read("log", "-1", "--format=%s", commit);
const named = (git: Git, commit: string) => `${commit.slice(0, 12)} (${subjectOf(git, commit)})`;

/** The tree of `fix`'s own change applied to `onto`; `fix` must be one ordinary commit on main. */
function applied(git: Git, fix: string, onto: string, main: string): string {
  if (!onMain(git, fix, main)) throw new Error(`Commit ${named(git, fix)} is not on main. A fix merges to main first, and only then goes into a build.`);
  const [parent, ...others] = parentsOf(git, fix);
  if (!parent || others.length > 0) throw new Error(`Commit ${named(git, fix)} is a merge. Name the commits it merged, which carry the fix.`);
  const merged = git.run(["merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", `--merge-base=${parent}`, onto, fix]);
  const [tree = "", ...files] = merged.out.split("\0").filter(Boolean);
  if (merged.status !== 0) {
    throw new Error(
      `Commit ${named(git, fix)} does not apply cleanly to this build, in ${[...new Set(files)].join(", ")}. Stop here and report it: the captain chooses between a new build from main with its one day, or publishing with the fault named.`,
    );
  }
  if (tree === treeOf(git, onto)) throw new Error(`Commit ${named(git, fix)} changes nothing in this build, which already holds it.`);
  return tree;
}

const PICKED = /\n\n\(cherry picked from commit ([a-f0-9]{40})\)\n*$/;

/** The source: `start`'s commit with each fix's own change on top, oldest first. The same request makes the same commit. */
export function makeSource(cwd: string, start: string, fixes: readonly string[], main: string): string {
  const git = gitIn(cwd);
  if (!TAG.test(start)) throw new Error("Start at the android-v tag of the build to repair, such as android-v0.3.0.");
  if (fixes.length === 0) throw new Error("Name each fix by its commit on main.");
  let source = git.read("rev-parse", "--verify", `refs/tags/${start}^{commit}`);
  for (const given of fixes) {
    const fix = git.read("rev-parse", "--verify", `${given}^{commit}`);
    const tree = applied(git, fix, source, main);
    const [name = "", email = "", date = ""] = git.read("log", "-1", "--format=%an%n%ae%n%aI", fix).split("\n");
    source = git.run(["commit-tree", tree, "-p", source], {
      input: `${subjectOf(git, fix)}\n\n(cherry picked from commit ${fix})\n`,
      env: {
        GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date,
      },
    }).out.trim();
  }
  return source;
}

export type FixSource = { source: string; start: { tag: string; commit: string }; added: { fix: string; subject: string }[] };

/**
 * What a source holds: the newest tagged build under it and the main commits added since. Refuses a source with any
 * change that is neither in that build nor on main. A starting build that was itself a replacement is read the same way,
 * down to main, since a tag alone proves nothing about its commit.
 */
export function readSource(cwd: string, source: string, main: string): FixSource {
  const git = gitIn(cwd);
  if (!COMMIT.test(source)) throw new Error("Name the source by its full commit id.");
  if (git.run(["cat-file", "-e", source]).status !== 0) throw new Error(`This clone holds no commit ${source}. Push the branch that \`make\` printed, then start a new request.`);
  if (onMain(git, source, main)) throw new Error(`Commit ${named(git, source)} is on main itself. Leave the source empty to build main, or make one with android-fix-source.ts.`);
  const added: FixSource["added"] = [];
  let start: FixSource["start"] | undefined;
  let commit = source;
  while (!onMain(git, commit, main)) {
    const [parent, ...others] = parentsOf(git, commit);
    const fix = PICKED.exec(`${git.read("log", "-1", "--format=%B", commit)}\n`)?.[1];
    if (!parent || others.length > 0 || !fix) throw new Error(`Commit ${named(git, commit)} is not on main and names no single main commit it repeats, so this source holds a change of its own.`);
    if (applied(git, fix, parent, main) !== treeOf(git, commit)) {
      throw new Error(`Commit ${named(git, commit)} is not what main's commit ${fix.slice(0, 12)} changes: it was altered by hand, so this source holds a change of its own.`);
    }
    if (!start) added.unshift({ fix, subject: subjectOf(git, fix) });
    commit = parent;
    start ??= tagged(git, commit);
  }
  if (!start) throw new Error(`No android-v tag names commit ${named(git, commit)}, where this source starts. Start at a build Google Play already holds.`);
  return { source, start, added };
}

function tagged(git: Git, commit: string): FixSource["start"] | undefined {
  const tag = git.read("tag", "--points-at", commit, "--list", "android-v*", "--sort=-version:refname").split("\n").find((name) => TAG.test(name));
  return tag ? { tag, commit } : undefined;
}

/** Refuses a version whose tag already names another build's source: the tag would then never name this one. */
export function freshVersion(cwd: string, version: string, source: string): void {
  const git = gitIn(cwd);
  const tag = `android-v${releaseVersion(version)}`;
  if (!git.read("tag", "--list", tag)) return;
  const held = git.read("rev-parse", "--verify", `refs/tags/${tag}^{commit}`);
  if (held !== source) throw new Error(`${tag} already names commit ${held.slice(0, 12)}. Give this build a version of its own.`);
}

export function describe({ source, start, added }: FixSource): string {
  return [
    `This build starts at ${start.tag} (${start.commit}) and adds ${added.length === 1 ? "one commit" : `${added.length} commits`} from main:`,
    "",
    ...added.map(({ fix, subject }) => `- ${fix} ${subject}`),
    "",
    `Its source is ${source}. It holds no other change.`,
  ].join("\n");
}

/** The short-lived branch that carries a source to GitHub until its android-v tag does; ci.yml starts nothing on tmp/. */
export const fixBranch = (source: string) => `tmp/android-fix-${source.slice(0, 12)}`;

type LaneRun = { id: number; status: string; conclusion: string | null; head_sha: string; display_title: string; html_url: string };
type Waiting = { request?: typeof fetch; pause?: (ms: number) => Promise<unknown> };

/**
 * Runs the source's own android.yml, every journey and older Android version included, and passes only when it did.
 * The release's own copy of that workflow belongs to main and may name a script or an action this older source lacks.
 * An earlier whole run of this source is waited for instead of repeated: android.yml's repeat guard refuses a second
 * one, so after a chance failure its rerun jobs are the only way to a pass, and a new release request must take it.
 */
export async function runLane(env: Environment, { request = fetch, pause = delay }: Waiting = {}): Promise<string> {
  const { SOURCE: source = "", GITHUB_REPOSITORY: repository = "", GITHUB_TOKEN: token = "" } = env;
  if (!COMMIT.test(source) || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !token) throw new Error("Missing SOURCE, GITHUB_REPOSITORY or GITHUB_TOKEN.");
  const branch = fixBranch(source);
  const actions = `/repos/${repository}/actions`;
  const read = <T>(path: string) => readGitHub<T>(`${actions}${path}`, token, { request });

  const joinedOlder = async (run: LaneRun) => {
    const { jobs } = await read<{ jobs: { name: string; conclusion: string | null }[] }>(`/runs/${run.id}/jobs?per_page=100`);
    return jobs.some((job) => /older Android/.test(job.name) && job.conclusion !== "skipped");
  };
  const { workflow_runs } = await read<{ workflow_runs: LaneRun[] }>(`/workflows/android.yml/runs?head_sha=${source}&event=workflow_dispatch&per_page=100`);
  let id: number | undefined;
  for (const run of workflow_runs.sort((one, two) => two.id - one.id)) {
    if (run.display_title !== "android · whole request" || run.conclusion === "cancelled" || !(await joinedOlder(run))) continue;
    id = run.id;
    break;
  }

  if (!id) {
    const response = await request(`https://api.github.com${actions}/workflows/android.yml/dispatches`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/json" },
      body: JSON.stringify({ ref: branch, inputs: { journeys: "true", older_android: "true" }, return_run_details: true }),
      signal: AbortSignal.timeout(60_000),
    });
    const answer = (await response.json().catch(() => null)) as { workflow_run_id?: number; message?: string } | null;
    if (!response.ok || !answer?.workflow_run_id) {
      throw new Error(`GitHub started no Android checks on ${branch}: HTTP ${response.status}${answer?.message ? `, ${answer.message}` : ""}. The branch must hold ${source}, and its android.yml must join on the older Android versions.`);
    }
    id = answer.workflow_run_id;
  }
  let said = false;
  for (;;) {
    const run = await read<LaneRun>(`/runs/${id}`);
    if (run.head_sha !== source) throw new Error(`${branch} holds ${run.head_sha}, not this build's source ${source}, so its checks say nothing about it: ${run.html_url}`);
    if (!said) console.log(`The source's Android checks run in ${run.html_url}`);
    said = true;
    if (run.status === "completed") {
      if (run.conclusion !== "success") throw new Error(`The source's Android checks ended as ${run.conclusion}: ${run.html_url}. When the build has nothing to repair, rerun that run's failed jobs, then start a new request, which takes its result.`);
      return `Every Android check passed on ${source}: ${run.html_url}`;
    }
    await pause(30_000);
  }
}

async function main() {
  const env = process.env;
  const [command, ...args] = process.argv.slice(2);
  const say = (line: string) => {
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  const cwd = process.cwd();
  if (command === "make") {
    const [start = "", ...fixes] = args;
    const source = makeSource(cwd, start, fixes, "refs/remotes/origin/main");
    const made = readSource(cwd, source, "refs/remotes/origin/main");
    return console.log([
      describe(made),
      made.added.length > 1 ? "\nMore than one commit is no fix alone, so testers need it for a full day." : "",
      `\nPush it:     git push origin ${source}:refs/heads/${fixBranch(source)}`,
      `Request it:  android-release.yml on main, with source ${source} and the next version`,
    ].join("\n"));
  }
  if (command === "check") {
    const read = readSource(cwd, env.SOURCE ?? "", env.GITHUB_SHA ?? "");
    freshVersion(cwd, env.ANDROID_VERSION ?? "", read.source);
    return say(describe(read));
  }
  if (command === "lane") return say(await runLane(env));
  throw new Error("Use make, check or lane.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "The fix's source could not be read.");
    process.exitCode = 1;
  });
}
