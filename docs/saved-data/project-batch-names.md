# A batch branch name that waits

The migration `src/core/storage/migration-steps/project-batch-names.ts` adds the nullable `repos.batch_names_json` (`batchNamesSchema`, `src/shared/batchNames.ts`):
the batch branch name that waits for the project's check files, and the names whose rules are still to come out (`docs/forge.md`, "A new name waits for the checks").
`RepoRegistry` is its only writer, and writes it with `repos.batch_branch`, the name in use.
Every existing row keeps null, which reads as neither, so nothing changes until a person saves another name.
A value that does not read as its shape reads as neither, and the name in use stays.

An older build refuses the profile, because its migration history names a migration it does not know (`docs/saved-data-compatibility.md`, "Before services start").
To undo it, drop the column and remove the migration's history row: the name in use stays, a waiting name is forgotten, and its task stays an ordinary one.
The format revision therefore stays at 1.
