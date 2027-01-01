`inf:work:read-workflow` takes an optional `watch`: with `runId` alone, the home watches a running run that is not the task's own, such as another task's or a batch's, which a short read alone no longer watches.
The computer a task runs on sends `created` with each read, the branches the task made through that computer's git endpoint, in place of any the crewmate named, so a run on one of them is the task's own.
A home without the change ignores both and watches every running run a short read finds, as before.
A computer without the change sends neither, and its crewmate is still told a short read watches its run, so the home reads that computer's short read as one with `watch` and watches every running run that crewmate reads.
