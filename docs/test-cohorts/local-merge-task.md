# The local merge task's harness

`tests/helpers/localMergeTask.ts` starts each case's task in a real git project and working copy,
so the unit cohort fence (`tests/lint/unit-cohort.grit`) refuses an import of it,
and every file that imports it is on the integration list.
A shared in-memory worker grows with every file it runs,
and on Linux starting a program takes longer the more memory the process that starts it holds,
so a file that starts many gits slows there far more than the files beside it.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/changeStory.local.git.test.ts` | real git: a local-only task's working copy and the 54 to 176 gits each case starts there, at the run's own priority | 10 s (Linux fastest 1.5 s for its slowest case) |
