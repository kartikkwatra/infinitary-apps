# The links to shared copies

The `shared-copies` migration adds the table `shared_copies`:
one row per listing of the person's,
with the panel or runbook it belongs to and a JSON column `facts` (`src/core/listings/sharedCopyStore.ts`, its only writer; `docs/listing-share.md`, "Linked copies").
Every start fills it from the shares kept on tasks,
so a database from before gets its links with no step by hand.
A row whose facts this build cannot read is left where it is and read as no link.
That start seeks those tasks through the optional `task_permissions_share` index,
installed on opening the current schema without a migration version,
which an older build keeps up to date on its own writes.
The files of each saved state stay in the personal workspace's git,
held by `refs/shared-copies/<tree>`.
`samples` in the facts holds the made-up answers the shared pictures were drawn from, and is absent on a link from before it.
`own.behind` in the facts, and `own.state.behind` in a share kept on a task, names each file whose change the last version dropped, with the workspace commit that file is still level with.
It is absent where nothing was left behind, as on every older link.
A build from before it drops it when it saves the row, which costs only the words for such a change: the saved files still say that it changed.
`own.brought` in the facts names the workspace commits since that state that only brought GitHub's changes in,
so Mine tells them as no change of the person's;
it is absent once the state holds everything.
A build from before it drops it when it saves the row, which costs only that such a commit is told as theirs.
A write kept on a task may hold `share` with `change: "bring"` and `bring`, what its click writes over the person's own copy;
an older build refuses that click, since it holds no files to share.
An older build reads neither the table nor the refs,
so the saved-data format revision stays.
A share kept on a task may also hold `own` and `sharesKept` (the kept changes it lets out, each by `keptId`),
which an older build ignores,
as it does `samples` and `version`, what a new version's card says.
`own.state` is null for a share made before the workspace's first commit,
and the next read of GitHub saves the person's files then.
