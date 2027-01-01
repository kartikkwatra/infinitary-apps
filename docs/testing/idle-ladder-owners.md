# What the idle ladder's owners select

`IdleLadder` (`src/core/orchestrator/idleLadder.ts`) decides whose turn a task is and makes two owners its callers reach through it:
`ladder.rungs` (`idleRungs.ts`) is the nudge, the wakes and the reminders of a request;
and `ladder.taskWaits` (`idleTaskWaits.ts`) what each task waits on, and which of those waits have ended.
Only `idleLadder.ts` imports either, so an edit to one selects the unit tests the ladder selects.
`idleLadder.ts` also stays the only product module that imports `idleStallCard.ts`,
and hands the rungs the call that raises the card:
imported from the rungs,
the card would share no single importer with `idleStallCardNames.ts`,
whose edits would stop selecting the ladder's tests.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short of what only the owners import.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests the ladder's journey for those files, and `tests/affected-journeys.test.ts` holds it.
