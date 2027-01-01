import type { ProjectUses } from "./projectUses";
import type { TaskUseSecret, TaskUses } from "./taskUses";

/** What lets one secret of a run be used with no card, as it stood when the run was prepared. */
type Source =
  | { by: "setting"; ref: string }
  | { by: "task"; id: string; secret: TaskUseSecret }
  | { by: "project"; project: string; id: string; secret: TaskUseSecret };

/**
 * Why a run that no saved decision covers starts with no card: each secret it
 * names is covered by a yes of its own (docs/secrets.md, "For this project").
 * `by` names the widest yes it rests on, which history and the crew hear:
 * `project` when any secret rests on the project's, otherwise `task`.
 */
export type Coverage = { by: "task" | "project"; sources: readonly Source[] };

/** The yeses a run can rest on, read live at each question. */
export type CoverageFacts = {
  taskUses: Pick<TaskUses, "find" | "stillCovers">;
  projectUses: Pick<ProjectUses, "find">;
  /** The secrets set to Always allowed; none while the administrator's policy turns standing yeses off. */
  alwaysAllowed: () => readonly string[];
  /** The id of the task's project now, from the task's record; none while the policy turns project yeses off. */
  projectOf: (task: string) => string | undefined;
};

/**
 * The one reading of whether a task's run is covered, secret by secret:
 * Always allowed, then the task's own allowance on the computer the program
 * runs on (`computer` absent for this one), then its project's yes, which
 * covers every computer. Nothing when any secret is left uncovered, or when
 * the setting alone covers them, which `evaluateRules` answers. The caller
 * asks only for a run no saved Never, Ask or Allow meets.
 */
export function coverageOf(
  facts: CoverageFacts,
  task: string,
  computer: string | undefined,
  secrets: readonly TaskUseSecret[],
): Coverage | undefined {
  const always = facts.alwaysAllowed();
  const project = facts.projectOf(task);
  const sources: Source[] = [];
  for (const { ref, version, revision } of secrets) {
    const secret = { ref, version, revision };
    if (always.includes(ref)) {
      sources.push({ by: "setting", ref });
      continue;
    }
    const allowance = facts.taskUses.find(task, computer, [secret]);
    if (allowance) {
      sources.push({ by: "task", id: allowance.id, secret });
      continue;
    }
    const yes = project === undefined ? undefined : facts.projectUses.find(project, secret);
    if (!yes) return undefined;
    sources.push({ by: "project", project: yes.project, id: yes.id, secret });
  }
  const by = sources.some((one) => one.by === "project")
    ? "project"
    : sources.some((one) => one.by === "task")
      ? "task"
      : undefined;
  return by && { by, sources };
}

/**
 * Whether every yes the run was prepared under still stands, asked again right
 * before it starts: one that ended stops the run even where another yes has
 * come to cover the same secret, since the run's history names the first.
 */
export function stillCovered(facts: CoverageFacts, task: string, coverage: Coverage): boolean {
  return coverage.sources.every((one) => {
    if (one.by === "setting") return facts.alwaysAllowed().includes(one.ref);
    if (one.by === "task") return facts.taskUses.stillCovers(one.id, [one.secret]);
    return (
      facts.projectOf(task) === one.project &&
      facts.projectUses.find(one.project, one.secret)?.id === one.id
    );
  });
}

/** The project yeses a run rests on, whose last day of use it moves. */
export function projectYesesOf(coverage: Coverage | undefined): string[] {
  return (coverage?.sources ?? []).flatMap((one) => (one.by === "project" ? [one.id] : []));
}
