import type { WorkOrderResponse } from "@shared/work";
import type { CrewMachines } from "../placed/crewMachines";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "../tasks/taskService";
import type { ChangeLineCount, WorkspaceService } from "../workspace/workspaceService";

type Reading = WorkOrderResponse<"inf:working-copy:revision">;

/**
 * The lines a task's change adds and deletes at `head`, as the merge
 * card's Lines cell shows them (docs/card-authoring.md, "The host's settle
 * facts"). They are counted from the nearest version under the head that a
 * merge approval of another task covers, since that work merges on its own,
 * or that the change's record says it started on, whether or not its
 * approval still stands; with none, from the batch the change was rebuilt
 * on or where it left the default branch.
 *
 * Only the home knows which commits are approved, so for a change on
 * another computer (`there`, with its reading at `head`) it names them and
 * that computer counts again. A count it could not take again is
 * undefined, never the first one, which would show the work under the
 * change as its own. An older computer names no commits and its first count
 * stands.
 */
export async function ownChangeLines(
  options: {
    tasks: TaskService;
    workspace: Pick<WorkspaceService, "commitsUnder" | "changeLines">;
    machines?: Pick<CrewMachines, "revision">;
  },
  record: TaskRecord,
  read: {
    head: string;
    batchBases: readonly string[];
    /** The branch counted from in place of the project's own (`WorkspaceService.taskReviewBase`). */
    defaultBranch?: string;
    there?: { machine: string; reading: Reading };
  },
): Promise<ChangeLineCount | Reading["changeLines"] | null> {
  const { tasks, workspace, machines } = options;
  const { head, batchBases, defaultBranch, there } = read;
  const startedOn = tasks.graph.startedOn(record)?.head;
  const commits = there
    ? (there.reading.commitsUnder ?? [])
    : await workspace.commitsUnder(record.repoDir, head, defaultBranch);
  const approved = new Set(tasks.graph.approvedAmong(record, commits));
  const versions = commits.filter((commit) => commit === startedOn || approved.has(commit));
  if (!there)
    return workspace.changeLines(
      record.repoDir,
      head,
      // Named last too: a long change's list of commits ends before the version it started on.
      [...versions, ...(startedOn ? [startedOn] : [])],
      defaultBranch,
      batchBases,
    );
  const { machine, reading } = there;
  if (!versions.length || versions[0] === reading.builtOn) return reading.changeLines;
  const again = await machines
    ?.revision(machine, record.id, head, startedOn, batchBases, undefined, undefined, versions)
    .catch(() => undefined);
  return again?.changeLines;
}
