# What the workspace service's owners select

`WorkspaceService` (`src/core/workspace/workspaceService.ts`) keeps three owners behind its own methods:
`startBases.ts` is where a task's work starts, with every fetch of one repository in turn,
`defaultRepo.ts` the default workspace a task with no project works in,
and `reviewBases.ts` the ref a change is measured from where that is not `origin`'s default branch.
Only `workspaceService.ts` imports any of them, type imports included, so an edit to one selects the unit tests the service selects.
A second importer ends that, so `ReviewBases` takes the fetch it needs from `StartBases` as a function,
and `projectFilesHeads.ts` reads the `DispatchBase` type from the service.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short of them.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests the journeys it misses.
Two more rows do the same for what those owners import: `forgeAuth.ts` and `projectFilesHeads.ts`, and `src/shared/contributions.ts`.
A fourth requests `standby-peers.spec.ts` for the service itself.
That journey imports `src/core/helper/run.ts`, which loads the service only through `cleanUp.ts` or `conversations.ts` and then `workingCopies.ts`, further than rule 14 reads.
`tests/affected-journeys.test.ts` holds all four.
