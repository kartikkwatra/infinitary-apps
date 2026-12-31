# The own-session check's budget

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/own-session-steps.test.ts` | bash running the script of each Linux step that runs tests in that step's own shell, with a stand-in test that hangs up its process group (`docs/testing/step-own-session.md`) | 5 s default |
