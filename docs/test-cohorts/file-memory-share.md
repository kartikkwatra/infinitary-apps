# A unit test file's share of memory

On Linux, a file of the `pure`, `unit` and `unit-isolated` projects may add at most 2 GiB to what its worker held as the file began.
One that adds more fails by name (`tests/helpers/fileMemory.ts`, a setup file).
The share is the one the workers are counted by (`TEST_PROCESS_MEMORY_BYTES` in `scripts/job-cores.ts`).
A shared worker is replaced before its next file once it holds 2 GiB,
so three workers hold at most 4 GiB each,
and with Vitest's own 1.4 GiB they fit GitHub's hosted 16 GB Ubuntu runner whatever files the measured times put in one group.

The check reads the peak, since a file that lets its memory go before it ends still fills the machine while it runs.
Only Linux lets a process start its peak afresh for each file, so a Mac or Windows run checks nothing.
A file that fails is repaired as `docs/test-cohorts/long-tests-close-databases.md` says, never by raising the share.

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/file-memory.test.ts` | a nested vitest run of `tests/fixtures/file-memory`, one forks worker shared across three files, two of which hold 256 MiB while they run (Linux only) | 10 s |
