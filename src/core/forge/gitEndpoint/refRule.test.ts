import { describe, expect, it } from "vitest";
import type { RefCommand } from "./pktLine";
import { type PushRights, pushVerdicts, type RepositoryFacts } from "./refRule";

/**
 * A bounded check of the push rule the approved plan gives the app's git
 * endpoint (`docs/forge.md`, "Crew git through the app"), every push of up
 * to three ref commands over a small world, written from these sentences:
 *
 * 1. A crewmate's push may create, update, force or delete only branches its
 *    task recorded, declared through the app or created through the
 *    endpoint, and may create a branch that does not exist yet.
 * 2. It never moves the default branch, a working branch, a tag or a ref
 *    outside `refs/heads/`, and moves nothing when the default branch could
 *    not be read.
 * 3. A key that only fetches pushes nothing; the app's own git pushes only
 *    the refs its one operation names.
 * 4. A push moves nothing unless every ref it names may move, multi-ref and
 *    atomic pushes alike, and each refused ref carries words.
 * 5. A stop a closed task left may only delete branches that task created,
 *    never create or update one, and never touch the default or a working
 *    branch, a tag or a ref outside `refs/heads/` (docs/leftover-programs.md,
 *    "At the close").
 */

const ZERO = "0".repeat(40);
const OLD = "1".repeat(40);
const NEW = "2".repeat(40);

const REFS = [
  "refs/heads/main",
  "refs/heads/release",
  "refs/heads/inf/recorded",
  "refs/heads/inf/made-here",
  "refs/heads/someone-else",
  "refs/tags/v1.0.0",
  "refs/notes/commits",
  "refs/heads/inf/brand-new",
];
const MOVES = [
  { name: "create", old: ZERO, new: NEW },
  { name: "update", old: OLD, new: NEW },
  { name: "delete", old: OLD, new: ZERO },
] as const;

const COMMANDS: RefCommand[] = REFS.flatMap((ref) =>
  MOVES.map((move) => ({ old: move.old, new: move.new, ref })),
);

const TASK: PushRights = {
  kind: "task",
  owned: new Set(["inf/recorded"]),
  createdHere: new Set(["inf/made-here"]),
};
const RIGHTS: { name: string; rights: PushRights }[] = [
  { name: "a task", rights: TASK },
  { name: "a fetch-only key", rights: { kind: "fetch" } },
  {
    name: "the app's push of main",
    rights: { kind: "app", refs: new Set(["refs/heads/main"]) },
  },
  { name: "the app's push of what git chooses", rights: { kind: "app", refs: "any" } },
  // A closed task that created a branch named like the default and working ones too.
  {
    name: "a closed task's stop",
    rights: { kind: "cleanup", created: new Set(["inf/made-here", "main", "release"]) },
  },
];
const REPOS: { name: string; facts: RepositoryFacts }[] = [
  {
    name: "main by default",
    facts: { defaultBranch: "main", workingBranches: new Set(["release"]) },
  },
  { name: "an empty repository", facts: { defaultBranch: "", workingBranches: new Set() } },
  { name: "an unread default", facts: { defaultBranch: null, workingBranches: new Set() } },
];

/** Sentences 1 to 3 for one ref alone, worked out from the sentences, not the module. */
function mayMoveAlone(command: RefCommand, rights: PushRights, repo: RepositoryFacts): boolean {
  if (rights.kind === "fetch") return false;
  if (rights.kind === "app") return rights.refs === "any" || rights.refs.has(command.ref);
  if (!command.ref.startsWith("refs/heads/")) return false;
  if (repo.defaultBranch === null) return false;
  const branch = command.ref.slice("refs/heads/".length);
  if (branch === repo.defaultBranch || repo.workingBranches.has(branch)) return false;
  if (rights.kind === "cleanup")
    return (
      command.new === ZERO &&
      command.old !== ZERO &&
      ["inf/made-here", "main", "release"].includes(branch)
    );
  const creating = command.old === ZERO && command.new !== ZERO;
  return branch === "inf/recorded" || branch === "inf/made-here" || creating;
}

function* pushes(maxLength: number): Generator<RefCommand[]> {
  let frontier: RefCommand[][] = [[]];
  for (let length = 1; length <= maxLength; length += 1) {
    const next: RefCommand[][] = [];
    for (const prefix of frontier)
      for (const command of COMMANDS) {
        const push = [...prefix, command];
        next.push(push);
        yield push;
      }
    frontier = next;
  }
}

describe("the endpoint's push rule, every push of up to three refs", () => {
  it.each(
    RIGHTS.flatMap((r) => REPOS.map((repo) => ({ ...r, repo: repo.name, facts: repo.facts }))),
  )("holds for $name on $repo", ({ rights, facts }) => {
    let checked = 0;
    for (const push of pushes(3)) {
      const verdicts = pushVerdicts(push, rights, facts);
      const every = push.every((command) => mayMoveAlone(command, rights, facts));
      expect(verdicts.map((v) => v.ref)).toEqual(push.map((c) => c.ref));
      for (const [index, verdict] of verdicts.entries()) {
        expect(verdict.allowed, `${push.map((c) => c.ref).join(", ")} at ${index}`).toBe(every);
        if (!every) expect(verdict.reason.length).toBeGreaterThan(0);
      }
      checked += 1;
    }
    // 24 commands: 24 + 24^2 + 24^3 pushes.
    expect(checked).toBe(14_424);
  });

  it("names the way that passes for each refused kind of ref", () => {
    const repo = REPOS[0]?.facts as RepositoryFacts;
    const reason = (ref: string, old = OLD) =>
      pushVerdicts([{ old, new: NEW, ref }], TASK, repo)[0]?.reason;
    expect(reason("refs/heads/main")).toContain("merge card");
    expect(reason("refs/heads/release")).toContain("merge card");
    expect(reason("refs/tags/v1.0.0")).toContain("approves");
    expect(reason("refs/heads/someone-else")).toContain("push a new branch");
  });
});
