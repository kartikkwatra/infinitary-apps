# The budgets of the checks on a batch combine that goes on

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/batches/combineResume.bounded.test.ts` | real git against a bare host: a connection lost at every call of a combine of six changes, against each thing that can move before the next try, at the run's own priority | 120 s per test |
| `src/core/batches/batches.resume.git.test.ts` | real git against a bare host, through the app's own batch owner: a held batch whose fix's combine meets a slow host, changes that join meanwhile and a restart, at the run's own priority | 60 s per test |
