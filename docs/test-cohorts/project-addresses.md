# The budget of the check on a project's address

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/workspace/projectAddress.bounded.test.ts` | real git at the run's own priority: a throwaway repository cloned, fetched and pushed over HTTP at a stand-in host on a local port, for every form of sign-in by every way an address arrives | 30 s per case (Mac slowest case about 2 s on a loaded host) |
