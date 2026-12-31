# The batch branch name's budget

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/batchBranchName.git.test.ts` | real git against a bare host, at the run's own priority | 20 s |
| `src/core/batches/nameFiles.git.test.ts` | real git against a bare host | 20 s |
| `src/core/workspace/batchBranchCheck.test.ts` | real git: one check of each of 1,589 names, and a project against a bare host | 30 s |
