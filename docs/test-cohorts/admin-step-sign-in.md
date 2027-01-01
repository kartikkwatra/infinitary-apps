# The budget of an administrator step's sign-in

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/terminalStep/sshStepSignIn.integration.test.ts` | `sshd` on loopback (`tests/helpers/sshServer.ts`), ssh and ssh-keygen, with a stand-in for sudo | 15 s (Mac slowest case 5.8 s) |
