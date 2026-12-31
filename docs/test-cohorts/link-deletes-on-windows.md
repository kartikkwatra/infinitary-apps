# The link-safe delete's Windows test

`src/core/removeWhole.windows.integration.test.ts` bundles the finish of a reset,
the kept personal set and `removeTreeSync` with Vite,
and runs them inside the Electron the app ships,
whose `rmSync` goes through a junction where plain Node's does not.
It runs only on Windows, in the Windows check's tests job (`.github/windows-tests/link-deletes.yml`).
Its budget is 60 s per case, for a Windows Electron's start, and 60 s for the bundle.
