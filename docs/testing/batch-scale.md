# The scale check's batches

Repo rule: this is how this repository's changes are checked, and no app behavior reads it.

Batches run their own comparison in `tests/scale-check.test.ts` (`tests/helpers/scaleBatches.ts`),
since their work is git processes,
reads of the project's host and turns of the batch queue more than rows.
The real batch code runs over real git with 40 changes in a held batch and 15,
then 60,
more approved while a pass runs.
It fails when any of the three counts grows faster than the line,
and when a pass starts ahead of a crewmate's write asked behind those arrivals.

Three waiting changes clash with a held change at both sizes:
practice compares each clashing change with every change ahead of it,
so a share of the line that clashes would make its git work grow with the line times that share.

It runs one order of events,
so a fault that needs a rare order is outside it.
A change to the batch code selects the scale check (`scripts/unit-reach-links.ts`).
