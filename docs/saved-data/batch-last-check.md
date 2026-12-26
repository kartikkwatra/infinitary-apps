# The last check of a batch line

A project's `repos.batch_json` keeps the result of the last finished check of the changes in its batch line (`BatchRecord.checked`,
`docs/forge.md`,
"The Batches panel"),
which each finished check replaces.
A record an earlier build saved has none, so its changes read as not checked yet until the next check, as before.
An older build's schema strips the field on read, so a record it saves loses the result.
Each entry's state is any text, so a state a later build adds never makes the record unreadable: this build shows that change as not checked yet.
No database migration or saved-data format revision is needed.
