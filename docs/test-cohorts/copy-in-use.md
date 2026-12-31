# The tests of a working copy in use

`src/core/workspace/copyInUse.integration.test.ts` retires and removes a copy in use by every way one leaves its path,
`src/core/orchestrator/copyInUse.start.integration.test.ts` runs an app start and a task's close over one,
`src/core/orchestrator/copyInUse.move.integration.test.ts` moves a task off one,
and `src/core/placed/copyInUse.link.integration.test.ts` drops and returns the link to a computer that holds one.
All four run real git and put the copy in use through `tests/helpers/copyInUse.ts`:
on Windows a program works in it,
and elsewhere the folder that holds it takes no changes,
which refuses the same rename.
They also run under Git for Windows in the Windows check's tests job (`.github/windows-tests/copy-in-use.yml`, `copy-in-use-start.yml`, `copy-in-use-move.yml` and `copy-in-use-link.yml`).
Their budgets are 60 s, 60 s, 120 s and 120 s per case, for a Windows git's start; the slowest case on a Mac takes 3.3 s, 2.6 s, 2.9 s and 5.7 s.
