# The Git LFS hooks-off tests

`src/core/workspace/gitLfsHooksOff.integration.test.ts` runs real git and Git LFS over one small project, with no network, through the app's own git runner.
It also runs under Git for Windows in the Windows check's tests job (`.github/windows-tests/lfs-hooks-off.yml`).
Its budget is 120 s per case, for a Windows git's start.
