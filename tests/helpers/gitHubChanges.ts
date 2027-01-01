/**
 * What GitHub answers about the files a version changes, worked out from commits in memory: its file
 * list for a pull request, its comparison of two versions and a version's top folder. Each has the
 * limits and the shape GitHub gave for outside pull requests #500 and #2099 on Dec 30, 2026: a
 * comparison names at most 300 files without saying so and none after its first page, and a pull
 * request's list holds at most 3,000.
 */

/** A commit's parents, and every file it holds by path. */
export type Commit = { parents: string[]; files: Record<string, string> };
export type Commits = Record<string, Commit>;
export type Row = { filename: string; previous_filename?: string; status?: string };

const notFound = () => Object.assign(new Error("Not Found"), { status: 404 });
const at = (commits: Commits, sha: string) => {
  const commit = commits[sha];
  if (!commit) throw notFound();
  return commit;
};
/** A commit and all it was made from. */
const held = (commits: Commits, sha: string): Set<string> =>
  new Set([sha, ...at(commits, sha).parents.flatMap((parent) => [...held(commits, parent)])]);

/** The newest commit two versions share. */
export function sharedStart(commits: Commits, one: string, other: string): string {
  const others = held(commits, other);
  const shared = [...held(commits, one)].filter((sha) => others.has(sha));
  const newest = shared.find((sha) =>
    shared.every((each) => each === sha || !held(commits, each).has(sha)),
  );
  if (newest === undefined) throw notFound();
  return newest;
}

/** The files that differ between two versions, by path, as GitHub's rows. */
export function changedFiles(commits: Commits, from: string, to: string): Row[] {
  const [before, after] = [at(commits, from).files, at(commits, to).files];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path])
    .toSorted()
    .map((filename) => ({
      filename,
      status:
        before[filename] === undefined
          ? "added"
          : after[filename] === undefined
            ? "removed"
            : "modified",
    }));
}

/** GitHub's file list for a pull request, `most` files long at most, and how many files it says the pull request changes. */
export function pullFiles(commits: Commits, base: string, head: string, most = 3_000) {
  const all = changedFiles(commits, sharedStart(commits, base, head), head);
  return { files: all.slice(0, most), changed_files: all.length };
}

/** GitHub's comparison `BASE...HEAD`, `main` naming the branch's newest commit. */
export function comparison(commits: Commits, main: string, basehead: string, page = 1) {
  const [base = "", head = ""] = basehead.split("...").map((end) => (end === "main" ? main : end));
  const from = sharedStart(commits, base, head);
  return {
    status:
      base === head ? "identical" : from === base ? "ahead" : from === head ? "behind" : "diverged",
    merge_base_commit: { sha: from },
    ...(page === 1 ? { files: changedFiles(commits, from, head).slice(0, 300) } : {}),
  };
}

/** A version's top folder. Each entry's id stands for what it holds, as git's does. */
export function topFolder(commits: Commits, sha: string) {
  const entries = new Map<string, [path: string, content: string][]>();
  for (const [path, content] of Object.entries(at(commits, sha).files).toSorted()) {
    const [name = ""] = path.split("/");
    entries.set(name, [...(entries.get(name) ?? []), [path, content]]);
  }
  return {
    tree: [...entries].map(([path, holds]) => ({
      path,
      mode: holds[0]?.[0] === path ? "100644" : "040000",
      sha: JSON.stringify(holds),
    })),
  };
}

/** A version made from commit `base` whose whole change is `rows`. */
export function changedBy(commits: Commits, base: string, rows: readonly Row[]): Commit {
  const files = { ...at(commits, base).files };
  for (const row of rows) {
    if (row.previous_filename) delete files[row.previous_filename];
    files[row.filename] = "the author's";
  }
  return { parents: [base], files };
}

/** The base GitHub kept for #500, the newer main its author had merged in, and its version then. */
export const KEPT_BASE = "9a19d1f60f17a827220d8f19d89b646c4ee1cddc";
export const MERGED_MAIN = "83c95c67bea021286baf21540697ffc0d08fbbf0";
export const MERGED_HEAD = "9e8c99b5fe40905e0f8b5679d4fa9ed430c46c22";
/** The 18 files #500 itself changes. */
export const OWN_500 = [
  "docs/axi-commands.md",
  "docs/card-authoring.md",
  "release-notes/changes/closing-note-reference.json",
  "release-notes/pictures/closing-note-reference-dark.webp",
  "release-notes/pictures/closing-note-reference-light.webp",
  "src/core/axi/seatRegistry.ts",
  "src/core/axi/seatTemplates.generated.txt",
  "src/core/orchestrator/settleOwners.discard.test.ts",
  "src/core/orchestrator/taskClose.ts",
  "src/core/pi/crewTools.ts",
  "src/core/prompts/contract-revisions/closing-note-links.md",
  "src/shared/linkify.test.ts",
  "src/shared/linkify.ts",
  "src/shared/plugins/frameScript.ts",
  "tests/e2e/closing-note-link.spec.ts",
  "tests/e2e/desktop-suites.ts",
  "tests/e2e/layout.ts",
  "tests/e2e/scenarios/closingNoteLink.ts",
];
/** Some of the 2,963 files main changed between those two commits, which GitHub's list named as #500's. */
export const MAINS_500 = [
  ".github/actions/change-base/action.yml",
  ".github/workflows/batch-checks.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/outside-start.yml",
  "scripts/android-test-plan.ts",
  "scripts/phone-work.json",
  "src/core/tasks/board.ts",
];

/**
 * A pull request GitHub keeps KEPT_BASE for although its author merged MERGED_MAIN in. Its change edits
 * `own`; main changed `mains` between the two, and the author's merge left `undone` as they were before.
 */
export function mergedMain({
  own = OWN_500,
  mains = MAINS_500,
  undone = [],
}: {
  own?: readonly string[];
  mains?: readonly string[];
  undone?: readonly string[];
} = {}): Commits {
  const all = (paths: readonly string[], content: string) =>
    Object.fromEntries(paths.map((path) => [path, content]));
  const before = all(mains, "before");
  const merged = all(mains, "main's");
  const files = { ...merged, ...all(undone, "before"), ...all(own, "the author's") };
  return {
    [KEPT_BASE]: { parents: [], files: before },
    [MERGED_MAIN]: { parents: [KEPT_BASE], files: merged },
    [MERGED_HEAD]: { parents: [KEPT_BASE, MERGED_MAIN], files },
  };
}
