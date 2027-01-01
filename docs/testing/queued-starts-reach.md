# What the queued half of a start selects

`CrewStarts` (`src/core/orchestrator/starts.ts`) starts a task.
Its `queued` owner, `QueuedStarts` (`queuedStarts.ts`), does what comes first for a queued row: its kind and brief, where and on which model it runs, and the waits it holds on.
Only `starts.ts` imports `queuedStarts.ts`, so an edit to either selects the same unit tests and journeys.

What only the queued half imports, such as `namedModel.ts` and `startWakes.ts`, is one import further from the tests that import `starts.ts` than the chooser follows.
A row in `scripts/unit-reach-links.ts` reads the imports of `queuedStarts.ts` and keeps selecting, for each, the three tests that reach it only that way.
`crewFacts.test.ts` reads the feed's Starting line through the crew harness, so it names `queuedStarts.ts` beside `starts.ts`.
`tests/unit-reach-starts.test.ts` holds both.
