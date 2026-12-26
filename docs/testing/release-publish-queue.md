# The final copy check's queue

A publishing release's `publish` job in `release.yml`,
its final copy check,
asks for the `release_publish` kind of `MAC_QUEUES`,
then `release_light`,
then `light`,
then the `mini-mac-virtual` label.
A dry run starts at `light`.

`release_publish` names `mini-mac-release-publish`,
which the placement service serves from the Mac mini's virtual Mac and each compute Mac's.
The job downloads every published copy,
so its queue starts it only on a Mac with the disk those copies fill free.
It ranks right after `release_light`,
so a check that waits for disk never holds the room another light release job needs.

A Mac whose free disk the service cannot read starts no job until a reading succeeds.
Taking `release_publish` out of `MAC_QUEUES` sends the job back to `release_light`,
which asks for no disk of its own.
`tests/release-workflows-runners.test.ts` ("the final copy check's queue") evaluates every set of those kinds, in a publishing release and a dry run.
