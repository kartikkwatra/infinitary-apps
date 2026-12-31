import { describe, expect, it } from "vitest";
import { startChecks } from "../scripts/intake/start-checks.mjs";
import { fileReads, ownFiles, passMark } from "../scripts/intake-labels.mjs";
import { type Commits, comparison, pullFiles } from "./helpers/gitHubChanges";
import {
  addPull,
  emptyWorld,
  outsideGitHub,
  PROJECT,
  project,
  say,
  type World,
} from "./helpers/outsideGitHub";

/**
 * Formal verification, bounded check. The rules, from INF-23758's goal and docs/public-ci.md, "Starting
 * a reviewed version":
 *
 * 1. GitHub's line starts no version whose .github/ differs from the main it holds, whatever GitHub's
 *    lists say; and none whose lists are cut short, cannot be read or differ with no older main to
 *    explain it.
 * 2. It holds no other version for its files.
 * 3. Of the files read as a version's own, none is only main's; and where they are called complete,
 *    none is missing.
 *
 * They run on the real scripts over every history of three versions of main, in which each step may
 * change a workflow and a script. The author holds any of the three, GitHub counts its list from any of
 * the three, and the author leaves each file as main has it, puts an older one of main's back or
 * writes their own. Each history runs with short and cut lists, and with each wrong answer in WRONG.
 * What a version changes is worked out here from the files' contents, never by a script. One wrong
 * answer is beyond them: a list that leaves out a script past the files a comparison names.
 */

const WORKFLOW = ".github/workflows/ci.yml";
const SCRIPT = "scripts/check.ts";
const MAINS = ["1", "2", "3"].map((digit) => digit.repeat(40)) as [string, string, string];
const VERSIONS = [0, 1, 2] as const;
/** As many of the author's own files as GitHub's comparison names at most, so any other is left out. */
const MANY = Array.from({ length: 300 }, (_, index) => `docs/own-${index}.md`);
/** Files main changes at every step, enough to cut a list of two short. */
const OFTEN = ["docs/main-1.md", "docs/main-2.md"];

/** A wrong or missing answer of GitHub's: the file its comparison, its list or both leave out, or a read it refuses. */
const WRONG: {
  comparison?: string;
  list?: string;
  refused?: "comparison" | "list" | "folder";
}[] = [
  {},
  { comparison: WORKFLOW },
  { list: WORKFLOW },
  { list: SCRIPT },
  { comparison: WORKFLOW, list: WORKFLOW },
  { refused: "comparison" },
  { refused: "list" },
  { refused: "folder" },
];

/** What a path holds in each of main's three versions, for each way its two steps may change it. */
const HISTORIES = [
  ["a", "a", "a"],
  ["a", "b", "b"],
  ["a", "a", "b"],
  ["a", "b", "c"],
] as const;

/** What an author may leave in a file: what main held in any version up to the one they hold, or their own. */
const left = (history: (typeof HISTORIES)[number], holds: number) => [
  ...new Set([...history.slice(0, holds + 1), "own"]),
];

/** Every history: main's three versions, the one the author `holds`, the one GitHub `kept`, and the version itself. */
function* everyHistory(version: string) {
  for (const workflow of HISTORIES)
    for (const script of HISTORIES) {
      const mains = VERSIONS.map((at) => ({
        [WORKFLOW]: workflow[at],
        [SCRIPT]: script[at],
        ...Object.fromEntries(OFTEN.map((path) => [path, String(at)])),
      }));
      for (const holds of VERSIONS)
        for (const newWorkflow of left(workflow, holds))
          for (const newScript of left(script, holds))
            for (const many of [false, true]) {
              const main: Record<string, string> = mains[holds] ?? {};
              const own = many ? Object.fromEntries(MANY.map((path) => [path, "own"])) : {};
              const files: Record<string, string> = {
                ...main,
                ...own,
                [WORKFLOW]: newWorkflow,
                [SCRIPT]: newScript,
              };
              const commits: Commits = {
                [MAINS[0]]: { parents: [], files: mains[0] ?? {} },
                [MAINS[1]]: { parents: [MAINS[0]], files: mains[1] ?? {} },
                [MAINS[2]]: { parents: [MAINS[1]], files: mains[2] ?? {} },
                [version]: { parents: [MAINS[holds]], files },
              };
              const real = new Set(Object.keys(files).filter((path) => files[path] !== main[path]));
              for (const kept of VERSIONS) yield { commits, main, files, real, holds, kept, many };
            }
    }
}

/** A project with one passed version on it, whose pull request and commits each case replaces. */
function passedWorld() {
  const world = emptyWorld();
  const pull = addPull(world, 1897, "ann");
  say(world, 1897, passMark(pull.head.sha));
  return { world, pull };
}

/** What the start says of the one version when asked by hand, which writes nothing. */
async function dryRun(github: ReturnType<typeof outsideGitHub>["github"], world: World) {
  const said: string[] = [];
  const summary = { addRaw: () => summary, write: async () => summary };
  await startChecks({
    github,
    context: { repo: project, eventName: "workflow_dispatch", ref: "refs/heads/main" },
    core: { info: (line: string) => said.push(line), setFailed: () => {}, summary },
    pullNumber: "1897",
    now: () => world.now,
  } as unknown as Parameters<typeof startChecks>[0]);
  return said[0] ?? "";
}

describe("the files a version itself changes, over every small history", () => {
  it("never starts a changed .github/, never holds another, and names no file of main's alone", async () => {
    const { world, pull } = passedWorld();
    const [owner = "", repo = ""] = PROJECT.split("/");
    const version = pull.head.sha;
    const broken: string[] = [];
    const seen = { cases: 0, starts: 0 };

    for (const history of everyHistory(version)) {
      const { commits, main, files, real, holds, kept, many } = history;
      const { files: all } = pullFiles(commits, MAINS[kept], version);
      const olderBase = kept < holds;
      Object.assign(world, { commits, main: MAINS[2] });
      pull.base.sha = MAINS[kept];

      for (const wrong of WRONG)
        for (const most of [2, 3_000]) {
          const listed = all.filter((file) => file.filename !== wrong.list);
          const isCut = listed.length > most;
          // A list too short to cut, or a file GitHub would not name anyway, repeats another case.
          if (most === 2 && !isCut) continue;
          if (wrong.list && listed.length === all.length) continue;
          if (wrong.comparison && !real.has(wrong.comparison)) continue;
          // Past the comparison's 300 files only the list speaks, so nothing can show that it left one out.
          if (many && wrong.list === SCRIPT && !olderBase) continue;
          world.files[1897] = listed.slice(0, most);
          pull.changed_files = listed.length;
          const { github } = outsideGitHub(world, {
            unread: (read, of) => read === wrong.refused && [version, "1897"].includes(of),
          });
          if (wrong.comparison) {
            const told = { ...files, [wrong.comparison]: main[wrong.comparison] ?? "" };
            const known = { ...commits, [version]: { parents: [MAINS[holds]], files: told } };
            github.rest.repos.compareCommitsWithBasehead = async ({ basehead, page }) => ({
              data: comparison(known, MAINS[2], String(basehead), Number(page)),
            });
          }
          const fail = (what: string) => {
            const [workflow, script] = [WORKFLOW, SCRIPT].map(
              (path) => `${MAINS.map((sha) => commits[sha]?.files[path]).join("")}→${files[path]}`,
            );
            if (broken.length < 5)
              broken.push(
                `${what}: ${JSON.stringify({ workflow, script, holds, kept, many, most, ...wrong })}`,
              );
          };
          seen.cases++;

          const answer = await dryRun(github, world);
          const starts = answer.includes("would start");
          const isChanged = real.has(WORKFLOW);
          const listsDiffer = Boolean(wrong.list) !== Boolean(wrong.comparison);
          const isUncertain =
            Boolean(wrong.refused) ||
            (many && (olderBase || isCut)) ||
            (!olderBase && (isCut || listsDiffer));
          if (starts && isChanged) fail("started a changed .github/");
          if (starts && isUncertain) fail("started on uncertain files");
          if (!starts && !isUncertain && !isChanged) fail(`held a version (${answer})`);
          if (starts) seen.starts++;

          if (wrong.refused) continue;
          const own = await ownFiles(pull, fileReads({ github, owner, repo, number: 1897 }));
          if (own.files.some((file) => !real.has(file.filename))) fail("named a file of main's");
          if (own.complete && !wrong.comparison && own.files.length !== real.size)
            fail("called a short list complete");
        }
    }

    expect(broken).toEqual([]);
    // Typed, so that no part of the bound can drop out unseen.
    expect(seen).toEqual({ cases: 19_016, starts: 972 });
  });
});
