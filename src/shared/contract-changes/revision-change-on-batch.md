# A revision names what a change on a batch version changed

The answer to `inf:working-copy:revision` adds the optional `onBatch` when its line count starts at one of the `batchBases` the home named: `from`, the commit the count starts at, and `changedFiles`, the paths changed since it.
That commit holds the batch or practice version the change is built on, without the change's own work.
Where the version holds earlier work of the change that cannot be taken out of it, the answer has no `onBatch` and `changeLines` says so in the optional `ownLeftIn`.
The home gives a reviewer those paths and that commit in place of `changedFiles`, which keeps its meaning.
A computer from before sends no `onBatch`, and the reviewer reads the change from the branch work goes into, as before.
A home from before ignores both fields.
