# A close with several pull requests

`src/core/orchestrator/settleOwners.openPulls.bounded.test.ts` closes a task that has several pull requests through the real check,
publication and settle owners,
over a stand-in host and one real git working copy whose branch each step changes.
Its budget is 15 s per case, and 180 s for the one case that runs all 277 orders of events (Mac slowest reading 110 s for the whole file, on a loaded host).
