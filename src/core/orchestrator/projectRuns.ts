import type { Forge } from "../forge";

/**
 * Reads kept shorter than the shared tick's minute: the check watch and the
 * run watch reading on one tick share one read of a project's runs, and the
 * next tick reads again.
 */
export const PROJECT_RUNS_KEPT_MS = 30_000;

type Runs = { id: number; head: string }[];

/**
 * Whether another run of a project runs now (docs/forge.md, "The check
 * watch"): one repository-wide read per project per tick
 * (`Forge.runsRunning`), shared by every watch of that project that waits in
 * its CI's queue. A host that cannot list its runs, or a read that fails,
 * answers false, so the wait counts as it always did.
 */
export class ProjectRuns {
  private readonly kept = new Map<string, { at: number; runs: Promise<Runs | undefined> }>();

  constructor(
    private readonly locate: (taskId: string) => { project: string; forge: Forge } | undefined,
  ) {}

  async othersRunning(
    taskId: string,
    own: { head?: string; run?: number },
    now: number,
  ): Promise<boolean> {
    const located = this.locate(taskId);
    if (!located?.forge.runsRunning) return false;
    const runs = await this.runsOf(located.project, located.forge, now);
    return (runs ?? []).some((run) => run.id !== own.run && run.head !== own.head);
  }

  private runsOf(project: string, forge: Forge, now: number): Promise<Runs | undefined> {
    const kept = this.kept.get(project);
    if (kept && now - kept.at < PROJECT_RUNS_KEPT_MS && now >= kept.at) return kept.runs;
    const runs = (forge.runsRunning?.() ?? Promise.resolve(undefined)).catch((caught: unknown) => {
      console.warn("[crew] could not read a project's running runs:", caught);
      return undefined;
    });
    this.kept.set(project, { at: now, runs });
    return runs;
  }
}
