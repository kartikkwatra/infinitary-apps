# A project can name its batches' branches

From the captain's ask that the branch name of a project's batch pull requests be customizable (INF-23273).

What the first mate is now told:

- `app_change project-settings` gains `batchBranch`: what the branch of a batched project's next batch starts with, or null for the app's own `infinitary-batch/`. The project's current name reads as `batchBranch` in its settings value.
- The guide on where one piece of work goes, `into`: it is never a batch's branch, whatever name that branch has.
- The `batch-held` wake, and the merge answer a batch's only change gets when that batch's checks failed: where the hold is for workflows that never started, or checks that were skipped, on the first batch under another name, it names them, that batch's branch and the name before it, says that a rule on the old name is the likely cause, and gives the two answers: the new name added to the rule, or that version declared passed where its changes rightly leave one out.

Home: the project-settings action line, the guide, and the wake, each saying its part once.
The fixed part grows by about 45 tokens by the app's count, all in the action line; the wake grows only where it applies.

Altered: "it must be a branch where the project lives, never infinitary-batch/ or the task's own branch" now reads "never a batch's branch or the task's own".
