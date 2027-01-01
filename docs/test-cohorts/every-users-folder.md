# The Windows test of a folder every account can read

`src/core/files/sameDisk.windows.integration.test.ts` leaves one folder in the PC's shared app data folder, as a home on Windows does, and reads its access list with Windows PowerShell.
It runs only on Windows, in the Windows check's tests job (`.github/windows-tests/every-users-folder.yml`).
Its budget is 60 s for its one case, for three starts of Windows PowerShell on a hosted Windows machine.
