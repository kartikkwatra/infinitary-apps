import type { RepoView } from "@shared/repos";
import { branchWorkGoesInto } from "@shared/workingBranch";
import type { TaskDelivery, TaskRecord } from "../storage/taskRecords";
import { branchProjectMergesInto, type HostDefaultBranch } from "./projectBranch";

const REREAD_MS = 60_000;

/**
 * The branch a merge card's change goes into, which its fact strip names on
 * every one (docs/forge.md, "A task's own branch").
 */
export class ChangeBase {
  /** The branch each project's changes merge into as last read, by project and kind of merge, and when that read began. */
  private readonly projects = new Map<string, { name?: string; at: number }>();

  /** `redraw` draws every open strip again once a project's branch is read: any of them may name it. */
  constructor(
    private readonly now: () => number,
    private readonly redraw?: () => void,
    private readonly hostDefault?: HostDefaultBranch,
  ) {}

  /**
   * The request's own base first, since a request can be moved where the
   * project lives, then the branch the task's work goes into. A `local`
   * merge puts the work in itself, so a request left from before the task
   * moved to it says nothing. A request in another project (`elsewhere`)
   * with no base read names none, never this project's.
   */
  of(
    record: TaskRecord,
    repo: RepoView | undefined,
    delivery: TaskDelivery | null | undefined,
    { elsewhere, local }: { elsewhere: boolean; local: boolean },
  ): string | undefined {
    const base = local ? undefined : (delivery?.checkTarget?.base ?? delivery?.prBase);
    if (base || elsewhere || !repo) return base;
    return branchWorkGoesInto(record, repo) ?? this.ofProject(repo, local);
  }

  /**
   * The last reading. A project's branch can change, so a draw reads it
   * again, at most once a minute: every record change draws the open cards,
   * and each read asks git or the host. A failed read keeps the last answer,
   * and names none where there is none, since a guess could be wrong.
   */
  private ofProject(repo: RepoView, local: boolean): string | undefined {
    const key = `${repo.id}\0${local}`;
    const last = this.projects.get(key);
    const at = this.now();
    if (!last || at - last.at >= REREAD_MS) {
      this.projects.set(key, { ...last, at });
      void branchProjectMergesInto(repo, local, this.hostDefault).then(
        (name) => {
          this.projects.set(key, { name, at });
          if (name !== last?.name) this.redraw?.();
        },
        () => {},
      );
    }
    return last?.name;
  }
}
