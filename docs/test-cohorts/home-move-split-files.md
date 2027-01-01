# The budgets of the first mate move's tests split by owner

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/homeMove/readyList.test.ts` | real git in the old home's projects, which the Ready list reads, at the run's own priority | 10 s for the file, as `homeMove.test.ts` |
| `src/core/homeMove/arriveOutcome.test.ts` | real git for each project's bundle and clone on both sides of a move, at the run's own priority, as `homeMove.test.ts` moves them, and the commit's two-second wait before it asks a computer out of reach again | 10 s for the file; 15 s on the abandon asked again, 30 s on starting the first mate here again, which waits out several asks |
