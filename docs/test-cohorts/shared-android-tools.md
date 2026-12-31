# The budgets of the shared Android tools' checks

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/android-tools.test.ts` | bash naming the NDK, `ps`, and the emulator stop in node beside a stand-in emulator, as tasks on a Mac run them | 5 s default; 60 s on every order of four events |
