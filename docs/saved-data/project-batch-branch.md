# A project's batch branch name

The migration `src/core/storage/migration-steps/project-batch-branch.ts` adds the nullable `repos.batch_branch`:
the text the branch of the project's next batch starts with (`docs/forge.md`, "A project's batch branch name").
`RepoRegistry` is its only writer.
Every existing row keeps null, which reads as the app's own `infinitary-batch/`, so nothing changes until a person writes another name.

A project's batch record (`BatchRecord`) adds five optional fields:

- `BatchRecord.workflows[].skipped`: the names of a workflow's checks that the last finished batch only skipped, absent for none.
- `BatchRecord.jobs`:
  the names of the jobs the last finished batch ran,
  where no check names its workflow:
  GitLab's jobs,
  Bitbucket Pipelines' steps and GitHub's checks no workflow owns;
  absent for none.
- `BatchRecord.workflowsOn`: the name the last finished batch's branch was made from, where it is not the app's own.
- `BatchRecord.ownBranches`: the branches this home was about to push under a name of the project's own, with the address and time of each, until the host was read without them.
- `BatchHold.notStarted`:
  what the last finished batch ran and the first batch under another name did not,
  by the name of each workflow or job that never started and each check that was skipped,
  with that batch's branch and the name before it.

A record without them reads as one whose batches all had the app's own name and skipped no check.
One without `jobs` expects none, so its first batch under another name is compared by workflows alone.
So a batch opened under another name before any batch finished on this version can hold for a check that was already skipped before, and never merges past one that ran.
An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
To undo it, drop the column and remove the migration's history row.
The older build then drops the five fields as it next saves a batch's record.
It reads an open batch by the branch on its record, so that batch still finishes, and it removes no leftover branch under a name of the project's own.
The format revision therefore stays at 1.
