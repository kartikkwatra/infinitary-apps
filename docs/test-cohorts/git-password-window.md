# The budgets of the checks that git opens no password window

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/gitPasswordWindow.bounded.test.ts` | real git, 144 runs a case and eight at a time, openssl, a loopback proxy and HTTPS stand-in host | 60 s for the two cases that run every spelling |
| `src/core/gitPasswordWindow.integration.test.ts` | real git, bash, ssh-keygen, and an SSH server on loopback where the computer has one | 5 s default; on Windows 120 s, 90 s of it for one program: a hosted Windows machine starts Git for Windows' own programs slowly the first time, and the first git case took 1 to 5.1 s on ten fresh ones and under 0.5 s when run again |
