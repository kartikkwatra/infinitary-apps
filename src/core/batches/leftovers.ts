import { BATCH_BRANCH_PREFIX, type BatchPushing, type BatchRecord } from "@shared/batches";
import type { RepoView } from "@shared/repos";
import { git, REMOTE_TIMEOUT_MS } from "../workspace/git";
import type { BatchesOptions } from "./batches";

/**
 * Batch branches left where the project lives (docs/forge.md, "Leftover batch branches"): a push
 * whose record was lost leaves a branch no batch names. The app removes one only when this home's
 * records do not name it, no pull request is open from it, and its version was combined at least
 * `LEFTOVER_BRANCH_AGE_MS` ago, since another person's home may batch the same project and push a
 * branch moments before it opens its pull request.
 *
 * Only the app's own `infinitary-batch/` is found by its pattern. A project's own batch branch
 * name is plain words a teammate may use too, so under one the app removes only the branches this
 * home saved before it pushed them (`BatchRecord.ownBranches`), each by its whole name.
 */

export const LEFTOVER_BRANCH_AGE_MS = 24 * 60 * 60_000;
/** How often a project's pass looks for them. */
export const LEFTOVER_LOOK_MS = 60 * 60_000;

const LEFTOVER_REF = "refs/infinitary/batch/leftover";

export type LeftoverInput = {
  repoDir: string;
  remote?: string;
  /** The batch branches this home's records name. */
  named: ReadonlySet<string>;
  /** The branches this home saved before pushing them here, under names no pattern may find. */
  own?: readonly { branch: string; at: number }[];
  /** Whether the host has an open pull request from the branch. */
  offered: (branch: string) => Promise<boolean>;
  now: number;
  /** Bound on each command that reaches the host; a test shortens it. */
  timeoutMs?: number;
};

/** Every batch branch a project's record still reads or pushes. */
export function branchesNamed(record: BatchRecord | undefined): string[] {
  return [
    ...(record?.open ? [record.open.branch] : []),
    ...(record?.pushing ? [record.pushing.branch] : []),
    ...(record?.rebuilds ?? []).map((told) => told.branch),
  ];
}

/**
 * Whether `branch` is one of this project's batches: under the app's own name, or saved here
 * under a batch branch name the project has or once had.
 */
export function isBatchBranch(branch: string, record: BatchRecord | undefined): boolean {
  return (
    branch.startsWith(BATCH_BRANCH_PREFIX) ||
    branchesNamed(record).includes(branch) ||
    (record?.ownBranches ?? []).some((own) => own.branch === branch)
  );
}

/**
 * `record` with the branch it is about to push kept for this look, where the project's own name
 * made it. Saved with the push itself, so no such branch is ever where the project lives with its
 * name unsaved.
 */
export function withOwnBranch(record: BatchRecord, pushing: BatchPushing): BatchRecord {
  const { branch, origin, at } = pushing;
  if (branch.startsWith(BATCH_BRANCH_PREFIX)) return record;
  const own = record.ownBranches ?? [];
  if (own.some((entry) => entry.branch === branch && entry.origin === origin)) return record;
  return { ...record, ownBranches: [...own, { branch, origin, at }] };
}

/** What a look removed, and which of `LeftoverInput.own` the host no longer has. */
export type Leftovers = { removed: string[]; gone: string[] };

/** Removes the leftover batch branches. */
export async function removeLeftovers(input: LeftoverInput): Promise<Leftovers> {
  const remote = input.remote ?? "origin";
  const network = {
    env: { GIT_TERMINAL_PROMPT: "0" },
    timeoutMs: input.timeoutMs ?? REMOTE_TIMEOUT_MS,
  };
  const listed = await git(
    input.repoDir,
    [
      "ls-remote",
      "--refs",
      remote,
      `refs/heads/${BATCH_BRANCH_PREFIX}*`,
      ...(input.own ?? []).map(({ branch }) => `refs/heads/${branch}`),
    ],
    network,
  );
  const own = new Set(input.own?.map(({ branch }) => branch));
  const there = new Set(listed.split("\n").map((row) => row.split("\t")[1]));
  // A push cut on its way may still land, so a name counts as gone only once it is that old too.
  const gone = (input.own ?? []).flatMap(({ branch, at }) =>
    !there.has(`refs/heads/${branch}`) &&
    !input.named.has(branch) &&
    input.now - at >= LEFTOVER_BRANCH_AGE_MS
      ? [branch]
      : [],
  );
  const removed: string[] = [];
  for (const row of listed.split("\n")) {
    const [head, ref] = row.split("\t");
    if (!head || !ref?.startsWith("refs/heads/")) continue;
    const branch = ref.slice("refs/heads/".length);
    // git matches a listed name at the end of a longer one too, so each is read whole here.
    if (!branch.startsWith(BATCH_BRANCH_PREFIX) && !own.has(branch)) continue;
    if (input.named.has(branch)) continue;
    await git(
      input.repoDir,
      ["fetch", "--quiet", "--no-tags", remote, `+${ref}:${LEFTOVER_REF}`],
      network,
    );
    const at = Number(await git(input.repoDir, ["show", "-s", "--format=%ct", head])) * 1000;
    if (!Number.isFinite(at) || input.now - at < LEFTOVER_BRANCH_AGE_MS) continue;
    if (await input.offered(branch)) continue;
    // The lease keeps a branch that moved since it was listed.
    await git(
      input.repoDir,
      ["push", "--quiet", `--force-with-lease=${ref}:${head}`, remote, `:${ref}`],
      network,
    );
    removed.push(branch);
  }
  return { removed, gone: [...gone, ...removed.filter((branch) => own.has(branch))] };
}

export class LeftoverBranches {
  /** When each project was last looked at: a restart looks again. */
  private readonly looked = new Map<string, number>();

  constructor(
    private readonly options: Pick<BatchesOptions, "repos" | "now" | "forgeFor" | "leftovers">,
    private readonly failed: (repoId: string, caught: unknown) => void,
    /** Drops the names the host no longer has from the project's `ownBranches`. */
    private readonly forget: (repo: RepoView, branches: readonly string[]) => void,
  ) {}

  /** Remove batch branches no batch names, looking at most once each `LEFTOVER_LOOK_MS`. */
  async look(repo: RepoView): Promise<void> {
    const now = this.options.now();
    const looked = this.looked.get(repo.id);
    if (!repo.origin || (looked !== undefined && now - looked < LEFTOVER_LOOK_MS)) return;
    this.looked.set(repo.id, now);
    const forge = this.options.forgeFor(repo);
    try {
      const { origin } = repo;
      const { removed, gone } = await (this.options.leftovers ?? removeLeftovers)({
        repoDir: repo.path,
        remote: origin,
        now,
        own: (this.options.repos.get(repo.id)?.batch?.ownBranches ?? []).filter(
          (entry) => entry.origin === origin,
        ),
        // Another project of this home may live at the same address.
        named: new Set(this.options.repos.list().flatMap(({ batch }) => branchesNamed(batch))),
        offered: async (branch) => (await forge.changeFor(branch)) !== null,
      });
      if (gone.length) this.forget(repo, gone);
      if (removed.length)
        console.info(`[batches] ${repo.id}: removed leftover batch branches ${removed.join(", ")}`);
    } catch (caught) {
      this.failed(repo.id, caught);
    }
  }
}
