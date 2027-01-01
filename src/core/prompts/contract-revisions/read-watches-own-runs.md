# A short read watches only the task's own runs

INF-17847, filed from INF-17436: a crewmate read another task's phone run while it looked at the queue, and the app watched that run for it for about eight hours, then told it to report what stopped its work when the run's owner cancelled it.
The crew's settled choice (INF-21776): a read watches by itself only the task's own runs, and any other run only when the read asks.

- `read_workflow`'s description now says a short read watches a running run of the crewmate's own, its branches or a run it started or reran, and any other run only with `watch true`, when its work waits for it.
  Its one home is that description; the answer of a read that saved no watch says the run's branch, whose branch it is and how to ask, and it is that call's refusal-style home for the rule.
- `read_workflow` takes a new parameter, `watch`, described as "With runId alone: watch a run that is not your own".
- The two answers of an accepted run start whose run number the app could not read now say to read the run "with runId alone and watch true".

Served sentences this revision alters:

1. (tool read_workflow) Before: A short read watches a running run (up to 3h, 5 runs/task), waking on first failure and completion; end your turn, never sleep or loop (already-read results send no wake).
   After: A short read watches a running run of your own (your branches, or a run you started or reran; up to 3h, 5 runs/task), waking on first failure and completion; end your turn, never sleep or loop (already-read results send no wake). Any other run is watched only with watch true, when your work waits for it.
   Mark: kept, narrowed to the task's own runs, with the new ask added.
2. (answer of an accepted run start) Before: Find the run with github_read, then call read_workflow with runId alone. Do not repeat the write.
   After: Find the run with github_read, then call read_workflow with runId alone and watch true. Do not repeat the write.
   Mark: kept, with watch true added; it is said in both answers whose run number the app could not read.
