# The budget of the check on a hook's paths under cmd.exe

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/hooks/hookWindowsPaths.bounded.test.ts` | the real `cmd.exe` and Node, for each of 240 command lines, eight at once; Windows only | 120 s for the bounded check |
