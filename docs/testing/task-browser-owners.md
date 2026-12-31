# What the task browsers' owners select

`TaskBrowsers` (`src/core/browser/taskBrowsers.ts`) keeps four owners behind its own methods:
`browserFacts.ts` is a browser as the captain reads it,
`pageWatchers.ts` who watches it and the room a view gives its page,
`captainOpens.ts` a page from the project and Open again,
and `endedBrowsers.ts` what stays of a stopped browser.
Only `taskBrowsers.ts` reaches them, so an edit to one selects the unit tests an edit to `taskBrowsers.ts` selects.

What only the owners import is one import further from the tests and journeys that start a task browser:
`engineRefusal.ts`, `googleRefusal.ts`, `projectServer.ts` and `webSignIns.ts` beside them, and `src/shared/deviceNames.ts`.
Two links in `scripts/unit-reach-links.ts` keep those unit tests selected, and `tests/unit-reach-task-browsers.test.ts` holds them.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short too.
Two rows of `FALLBACKS` in `scripts/affected-journeys.ts` request every journey `taskBrowsers.ts` requests for its owners,
and every journey that drives a task browser for those four imports.
`tests/affected-journeys.test.ts` holds both.
