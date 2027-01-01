# Tests of where a merge card counts a change's lines from

Every file here chains real git at the run's own priority.
`src/core/orchestrator/ownChangeLines.bounded.test.ts` is the bounded check.
It reads eighteen commit histories on this computer and through another one's working copy, with both ends of the order between them real (`tests/helpers/copiesThere.ts`).
Sixteen meet 120 pairs of states of the two versions under a change;
the two where the default branch already holds the first version meet the eleven states of the second.
It reads the eleven or ten pairs that share a first state side by side, since each waits on git alone.
Its budget is 60 s (Mac fastest 11.4 s for the slowest history, on a loaded host).
`src/core/orchestrator/ownChangeLines.test.ts` holds a change built on another task's approved version,
the same change once the default branch holds that work and moved on from it,
what an older computer is asked,
and a pushed version counted once as its checks are first read.
Its budget is 10 s (Mac slowest case 1.2 s).
`src/core/workspace/ancestry.bounded.test.ts` is the bounded check of which recorded version a change is measured from (`nearestAncestor`).
It writes every history of four commits into one folder and asks 840 times, eight at a time.
Its budget is 60 s (Mac 5.2 s for its one case).
`src/core/workspace/changeLines.test.ts` also counts the git processes a count among 40 recorded batch versions starts.
Its budget for that case is 15 s.
