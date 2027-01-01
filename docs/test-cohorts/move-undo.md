# A move's undo

Three integration tests drive a move's arrive and its undo over real files, git and SQLite, as `src/core/homeMove/homeMove.test.ts` moves a home.

- `src/core/homeMove/undoMove.bounded.test.ts` makes one real move, then ends and restarts its arrive and its undo at every change they make on disk, on copies of that move.
  Its budget is 90 s per case.
- `src/core/homeMove/undoAgain.test.ts` runs the undo a computer tries again by itself, with the old home gone.
  Its budget is 15 s per case.
- `src/core/homeMove/undoHeld.windows.integration.test.ts` has a PowerShell program hold a file of the placed record open while the move is taken back.
  It runs only on Windows, in the Windows check's tests job (`.github/windows-tests/undo-held.yml`).
  Its budget is 120 s per case, for a PowerShell's start.
