# What a held batch's versions carried

A project's `repos.batch_json` keeps,
for each version of a batch that held and that the record still names,
the changes that version carried,
in commit order (`heldCarried`,
`docs/forge.md`,
"A held batch").
A version is named in `repairSet.held`,
as a fix's base in `repairSet.fixes`,
or as the `heldBase` of a change in line or in the open batch.
`Batches.save` is its one writer,
and it drops a version once nothing names it.
The versions kept for an ended batch (`ended-batch-versions.md`) cannot stand in for it:
they name the tasks a version carried without their versions or order,
so they do not say which commit there holds a fix's earlier version,
and they go after 14 days while a fix may still wait.
A record saved by an earlier build has none.
The first save of this build fills it in for the versions the open batch still names with their changes,
and takes those of the version that holds from `repairSet.members`,
which still names a change sent back since.
A fix built on a held version whose changes the record cannot say is left out of the batch with a reason,
rather than carried without files of its own,
until the default branch holds that version.
An older build's schema strips the field on read,
and its next save of the record drops it.
No database migration or saved-data format revision is needed.
