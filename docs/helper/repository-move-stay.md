# A stay after a repository move

Started work with no commits of its own can go to another repository of its project (`RepositoryMoves`, `src/core/orchestrator/repositoryMoves.ts`).
Its conversation closes, its folder on the computer it ran on goes, and it starts again with a new conversation, which counts its events from the first, on the same computer too.
So the move ends the task's stay and begins the next one in the write that sends it there (`restartInRepository`, `src/core/tasks/repositoryMove.ts`).

- **One move, one stay.**
  No start has chosen a computer yet, so the stay has none (`NO_COMPUTER_YET`, `src/shared/workStay.ts`).
  The next start takes it to its computer under the same number (`TaskExecutionStore.placeStay`), whether that is the computer it left, another one or the first mate's own.
- **What the ended stay leaves.**
  The home sets its place in the ended stay's events aside at the next read, whatever build that computer runs.
  A late event of the ended stay is dropped and a late order of it refused, as after a move to another computer, and what waited on that stay is told (`TaskPlacement.stayChanged`).
- **A task an earlier build left stuck.**
  Earlier builds kept the stay at such a move, so two conversations shared one stay and the home took the new one's events as already heard.
  A computer's count below the place read from disk shows it, on a computer that numbers stays as on an older one (`PlacedSessions.earlierPlace`; `docs/helper.md`, "A place of one conversation").
  The home's next start sets the old place aside, ends the turn it never heard end and sends the waiting messages.
