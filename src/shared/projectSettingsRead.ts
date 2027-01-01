import { batchBranchName } from "./batchBranchName";
import type { BatchNameWait } from "./batchNames";
import { type RepoView, reviewGateOn } from "./repos";

function waitingRead({ name, state, lacking, task }: BatchNameWait) {
  return {
    name,
    state,
    ...(lacking?.length ? { lacking } : {}),
    ...(task ? { task: task.key } : {}),
  };
}

/** The project list a settings read shows, including the working branch. */
export function projectSettingsRead(projects: RepoView[]): Record<string, unknown>[] {
  return projects.map(
    ({
      id,
      name,
      scope,
      path,
      origin,
      host,
      kind,
      delivery,
      autonomy,
      decisionCards,
      mergeNotes,
      runsIn,
      rigor,
      costLimit,
      placementRequirements,
      noChecks,
      batchGap,
      batchBranch,
      batchNames,
      contributorDisclosure,
      fileSettings,
      reviewGate,
      workingBranch,
    }) => ({
      id,
      name,
      scope,
      path,
      origin,
      host,
      kind,
      delivery,
      autonomy,
      decisionCards: decisionCards ?? "ask",
      mergeNotes: mergeNotes ?? true,
      runsIn: runsIn ?? null,
      rigor,
      costLimit,
      placementRequirements,
      requireChecks: !noChecks,
      reviewGate: reviewGateOn({ reviewGate }),
      batchGap: batchGap ?? null,
      batchBranch: batchBranchName({ batchBranch }),
      // A name its files are not ready for yet, and where it stands.
      ...(batchNames?.wait ? { batchBranchWaiting: waitingRead(batchNames.wait) } : {}),
      contributorDisclosure: contributorDisclosure ?? null,
      ...(fileSettings ? { fileSettings } : {}),
      workingBranch: workingBranch ?? null,
    }),
  );
}
