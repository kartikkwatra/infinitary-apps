# Reading the batches

`tasks --batches` answers what the Batches panel shows ([`forge.md`](../forge.md),
"The Batches panel"),
for the first mate and every crewmate;
`--project` or `--key` narrows it,
and any other filter is refused.
Its pages are `batchReads`' (`src/core/pi/batchPages.ts`): the first page keeps the lines it was read from, so `--next` neither skips a change nor shows one twice while the line moves.
On a computer that runs work it goes home (`inf:work:tasks` with `batches`) only when the home lists the `tasks-batches` contract change;
an older home would drop the flag and list every task,
so the read is refused there,
saying to update Infinitary.
An unsafe data reader is refused it with the rest of `tasks`.
