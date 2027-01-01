# The budgets of the checks on a hook with args

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/hooks/hookArgs.integration.test.ts` | real Node and shell programs started as a person's hooks with `args`, their kept copies on disk | 5 s default (Mac slowest case 0.4 s) |
| `src/core/hooks/hookArgs.property.test.ts` | a real shell script started for each of 240 seeded hooks, eight at once, that writes down the arguments it was given | 30 s (Mac fastest 0.8 s) |
| `src/core/hooks/hookArgsWindows.bounded.test.ts` | a copy of Node started for each of 198 hooks that name a project file, eight at once; Windows only | 120 s for the bounded check |
