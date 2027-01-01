# A computer's last good reading

Windows and panels are handed a computer's last good reading in place of a missing one, with its true age, until it is ten seconds old (`RESOURCE_MAX_AGE_MS`).
So a connection replaced or dropped for a moment, or one failed or late answer, never empties a computer's row (INF-21957).
Past ten seconds the reason the computer cannot be read shows.
A computer with no good reading yet, such as one just joined, shows its reason at once.

What decides on a reading is handed the missing one at once: Automatic placement, the load line and the pressure watch.
`ComputerResourceFeed` (`src/core/placed/computerResourceFeed.ts`) keeps the two views apart:
`read`,
`readForUse` and the push carry the kept reading,
and so does the first mate's own `computers` read (`src/core/pi/appReads.ts`), which states its age;
`readCurrent`,
`readNext`,
`readAtRest` and the second view `emit` hands never do.
`src/core/placed/computerResourceRedial.test.ts` runs every order of six looks at a reading.
