# A temporary folder that does not work

A start keeps two things in the temporary folder:
on a Mac and Linux the socket of its single-instance lock,
and the private copy of a database it checks before opening it (`docs/saved-data-compatibility.md`).
A folder that is missing, full or cannot be written stops neither where another folder works.

Only a verdict on the data itself refuses it as unsupported.
A copy that could not be made is its own error,
`SavedDataCopyError`,
decided once in `readDatabaseSnapshot` for every caller:
the start's guard,
the knowledge collection,
the copy a run from source keeps and the one-time move.
It never lets the check pass, never changes the saved work, never offers a reset, and never ends a run with 65, so a service tries again.

- Before the single-instance lock, `keepTemporaryFolderUsable` (`src/core/storage/temporaryFolder.ts`) writes a small file in the system's temporary folder.
  Where that fails, it points the app and every program it starts at `private-temp` inside the data folder, and away from Windows at `/tmp` where that fails too.
  It never writes a data folder the start refuses.
  A one-time move puts the settings back before it starts the app again, since the next start deletes the move's own profile and a folder made in it.
- Chromium keeps the lock's socket in the folder `TMPDIR` names on Linux and `MAC_CHROMIUM_TMPDIR` on a Mac when the lock is asked for, so the change is made first.
  On Linux a folder path longer than 74 bytes leaves no room for the socket and Chromium aborts the app, so a longer one counts as not working.
  A Mac takes longer ones; there Chromium ignores `TMPDIR` and asks the system, so a start always names it the folder that was tried.
- A folder that takes the small file and not the whole database is met by `readDatabaseSnapshot`, which copies once more into a folder of its own beside the database and removes it after.
- A try or a copy that cannot be removed is left, and changes no answer.
- Where no folder works,
  or a saved file itself cannot be read,
  the window names that folder or file and the system's reason with no button (`pathFaultRefusal`),
  and a run prints the title and the reason and exits 1.
  Where no folder works, both do so before asking for the lock, which a full folder may still grant, unless the app is already open there.
  A lock that failed for lack of a temporary folder is told from one another program holds by the holder the lock names (`lockHeldByAnother`, `src/main/runCommand.ts`).
