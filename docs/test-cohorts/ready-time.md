# The ready time's budget

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/freeze/readyTime.integration.test.ts` | the system's answer for whether the test's own main thread is ready, in stalls of 0.8 s on the real clock that begin once the recorder has run for a second; on Linux, one of them on a processor shared with three programs that never rest | 10 s (Mac fastest per case 1.8 s) |
