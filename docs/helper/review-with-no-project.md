# Where a review of a task with no project starts

A task with no project on another computer is measured from the commit the home sent,
`SEEDED_REF` or its older name,
never from that computer's own default workspace, which may share no history with it (`docs/helper.md`, "Its working copies").
`seededReviewBase` (`src/core/workspace/changeReading.ts`) finds it for every reading made there:
a review's file list, line count and change reading,
the merge card's files,
and a short merge story (`docs/helper.md`, "Independent reviews").
That computer names the ref as `base`, and the review's brief gives it in place of the default branch, so the reviewer's own diff reads the same start.

That computer's own branch still serves where it meets the version at the commit sent or later.
Tasks of a project the home keeps on itself share one `SEEDED_REF`, moved by the latest of them, so it may name a branch the task does not go into.
