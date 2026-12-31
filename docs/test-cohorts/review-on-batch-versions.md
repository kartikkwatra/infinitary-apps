# The budget of the check on a review of a change built on a batch version

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/orchestrator/reviews.onBatch.bounded.test.ts` | real git in a scratch project for each place a change's version may start, with the diff and range-diff its reviewer's brief names run there, at the run's own priority | 60 s |
