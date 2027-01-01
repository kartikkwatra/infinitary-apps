# The budget of the check on where a Secrets run's folder is

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/secrets/runFolder.integration.test.ts` | `node` and `/bin/sh` scripts run through the Secrets owner and a work computer's command, from private copies under a scratch HOME with a space in its data folder's path (Mac and Linux only) | 60 s on the cases that run a script, 5 s default for the rest |
