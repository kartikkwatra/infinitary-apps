# Where crew commands run

The migration `src/core/storage/migration-steps/project-runs-in.ts` adds one nullable column to two tables (`docs/worker-environments.md`, "In the app"):

- `repos.runs_in`: the project's Runs in, `docker`, `podman`, `container`, `tart-linux` or `tart-macos`, and null for a working copy.
  A `cloud` saved here reads as Runs on Cloud sandbox with a working copy (`fromRow`,
  `src/core/workspace/repoRows.ts`);
  the project's next choice of Runs on clears it,
  and no build that knows this writes it again.
- `task_execution.runs_in`: the same for one task, written as it starts, so a later change of the project's setting moves no started task.
  Only a move out of a cloud sandbox writes it again, with what the task's commands run in from then on (`docs/helper/off-a-cloud-sandbox.md`).
  A task that starts in a cloud sandbox at whichever account takes it has `cloud` here (`cloud-sandboxes.md`).

`repos.runs_on` and a task's `shape.runs_on_ask` hold `cloud` where Runs on names a cloud sandbox.
An older build reads that value as the id of a computer it does not have, so the project's tasks wait there and run nowhere else.

Only `RepoRegistry` writes the first and a task's start or that move the second (`TaskStarts.claimForDispatch`,
`TaskPlacement.settleRunsIn`,
`TaskPlacement.commitComputerMove`),
and no published view reads them.
A task in a container also has a clone at its working copy's place with a note beside it,
`<folder>.clone.json` (`src/core/workspace/taskCloneFile.ts`),
the git settings the app reads that clone by in `.clone-settings/<task>` beside it (`src/core/workspace/cloneSettings.ts`),
and `environment.json` in its own folder,
which its close removes.
No older task has any of them, and a copy without the note is read as a worktree.
Every row already there stays null, so each project and each started task keeps its working copy.
A name a build does not know is refused as it is read, and never runs as a working copy.
An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
Dropping both columns and the migration's history row undoes it.
The format revision therefore stays at 1.
