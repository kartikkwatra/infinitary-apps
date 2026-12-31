# The budget of the check on the line for another Nix computer

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/update/nixProfile.integration.test.ts` | a real shell runs the line with stand-in `nix` and `nix-env` programs over throwaway homes | 5 s default |
