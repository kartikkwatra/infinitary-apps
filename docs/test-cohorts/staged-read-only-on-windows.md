# The staged read-only files' Windows test

`src/core/standby/stagedReadOnly.windows.integration.test.ts` bundles the home's stream, a computer that keeps a copy and a move's record with Vite,
and runs them inside the Electron the app ships,
whose `rmSync` refuses a read-only file on Windows where plain Node's removes it.
It runs only on Windows, in the Windows check's tests job (`.github/windows-tests/staged-read-only.yml`).
Its budget is 60 s per case, for a Windows Electron's start, and 60 s for the bundle.
