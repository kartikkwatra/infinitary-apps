# What the first mate move's code selects

The move's own tests drive both homes through `tests/helpers/homeMoveHarness.ts`:
`src/core/homeMove/homeMove.test.ts` a whole move and what crosses,
`readyList.test.ts` what the Ready list says before the click,
and `arriveOutcome.test.ts` an arrive that is cut short, refused or never answered.
The harness imports the move's two sides, `outgoing.ts` and `arriving.ts`, so what those import is one import further from a test than the chooser follows.
Rows in `scripts/unit-reach-links.ts` keep them selected:
what the two sides import selects `readyList.test.ts` and `homeMove.test.ts`,
the read of the programs a stopped app left copying (`copyingGit.ts`) selects `arriveOutcome.test.ts`,
and `src/core/platform.ts`, which decides how that read and a move's git start, selects both files beside `homeMove.test.ts`.
`tests/unit-reach-home-move.test.ts` holds them.
