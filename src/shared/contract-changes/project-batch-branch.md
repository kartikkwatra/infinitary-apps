# A project's batch branch name

Adds an optional `batchBranch` field to a project (`RepoView`): the text the branch of its next batch starts with.
`inf:repos:configure` takes an optional `batchBranch`: that text, or null to follow the app's own `infinitary-batch/`.
A batch hold takes an optional `notStarted`: what the last finished batch ran and the first batch under another name did not, by the name of each workflow that never started and each check that was skipped, with that batch's branch and the name before it.
Each entry of a batch record's `workflows` takes an optional `skipped`: the names of that workflow's checks the last finished batch only skipped.

A home without the change sends no `batchBranch`, so a view shows `infinitary-batch/`, as that home names its batches.
A home without the change reads the patch strictly, so it refuses a view's `batchBranch` with its reason and changes nothing.
A view without the change ignores `batchBranch` and shows no field for it.
It ignores `notStarted` too and shows the hold by its checks, among which each such workflow and check has a row of its own.
