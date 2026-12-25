# Tests of where a merge card counts a change's lines from

Both files chain real git at the run's own priority.
`src/core/orchestrator/ownChangeLines.bounded.test.ts` is the bounded check.
It reads seven commit histories, each against 120 pairs of states of the versions under a change, on this computer and through another one's working copy.
Its budget is 30 s (Mac slowest case 5.5 s).
`src/core/orchestrator/ownChangeLines.test.ts` holds the one case of a change built on another task's approved version.
Its budget is 10 s (Mac slowest case 1.2 s).
