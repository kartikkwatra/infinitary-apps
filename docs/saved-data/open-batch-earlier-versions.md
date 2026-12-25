# The open batch's earlier versions

A project's `repos.batch_json` keeps,
on its open batch,
each version that batch's branch carried while it stayed open,
its own and its early runs',
with the changes it was first saved with,
once the record no longer names it with them (`OpenBatch.earlier`,
`docs/forge.md`,
"A held batch");
`Batches.save` is its one writer,
and a new batch starts without it.
A batch saved by an earlier build has none,
and only versions its branch leaves from then on are kept:
a repair of a change approved on a version it left before reads the approved change from where it meets the default branch,
as before.
A change that had already left that batch's version when this build first saved it is not known to have been carried by it.
An older build's schema strips the field on read, and its next save of the record drops it.
No database migration or saved-data format revision is needed.
