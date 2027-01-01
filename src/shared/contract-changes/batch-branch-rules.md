# A batch branch name that waits for the checks

`inf:repos:batch-name-files` is a new read: which of a project's files name its batch branch name in use, before another is saved.
`inf:repos:configure` takes an optional `batchBranchRules` beside `batchBranch`: `add-first` or `use-now`.
A project (`repoViewSchema`) adds an optional `batchNames`: the name that waits for the check files, and the names whose rules are still to come out.
An older home refuses the read and the new field, so a newer window cannot save another name there until that app is updated, and nothing is saved in part.
An older view ignores `batchNames` and shows the name in use; its save of a name the check files lack is refused with those files' names.
