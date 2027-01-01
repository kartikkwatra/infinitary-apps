# The budget of the outside review's branch scan test

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/intake-branch-conflicts.test.ts` | real git and `scripts/intake/branch-conflicts.sh`: a bare origin with a pull request and crew branches, and a clone standing in for the shared git folder, at the run's own priority | 5 s default (Mac slowest case about 1.2 s, on a loaded host); 20 s on the case that stops a scan halfway |
