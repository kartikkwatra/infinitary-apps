# The budgets of the checks on a working copy whose folder is away

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/workspace/awayCopies.bounded.test.ts` | real git: four projects side by side, 72 copies each, and git's own cleanup in two of them | 60 s |
| `src/core/workspace/awayCopies.integration.test.ts` | real git | 15 s |
| `src/core/placed/placedMissingFolder.test.ts` | real git on both sides of a placed task's working copy, at the run's own priority, and a restart of the computer | 15 s |
