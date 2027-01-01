# What the inbox store's owners select

`InboxStore` (`src/core/storage/inboxStore.ts`) owns the inbox rows and makes three owners its callers reach through it:
`inbox.holds` (`laneHolds.ts`) is what keeps a lane waiting past its grace, a provider outage, a stuck lane or a crash hold;
`inbox.laneRefusals` (`laneRefusals.ts`) the lane's count of refusals in a row;
and `inbox.looks` (`heartbeatLooks.ts`) the heartbeat's looks.
Only `inboxStore.ts` imports the first two, and only it and `laneHolds.ts` import the list helper `placeholders.ts`, so an edit to any of these selects the unit tests the store selects.
A row in `scripts/unit-reach-links.ts` keeps the tests that read a lane's rows but import only the backoff from `laneHolds.ts` selected for the store itself.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short of `laneHolds.ts` and `placeholders.ts`.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests every journey the store requests.
`tests/unit-reach-owners.test.ts` and `tests/affected-journeys.test.ts` hold both.
