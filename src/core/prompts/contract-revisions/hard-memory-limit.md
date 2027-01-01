# The hard memory limit

Two programs of one crew command, started outside the heavy-run line, took 76 GB and brought a Mac down. The captain asked for a hard limit: on a Mac about to run out of memory, a process outside the server stops the largest crew program that is outside the line or far over its declared size, and tells its crewmate.

A crewmate is told of the limit beside the heavy-run instruction (`loadLine` in `src/core/pi/piResources.ts`), so it knows why a command outside the line may end, and the load command's own help says the same. Whoever ran a stopped program hears it once in a wake (`memory-stopped`, `src/core/orchestrator/jobWakes.ts`): what was stopped and where, what it held and, for a run, what it declared, that a file or a git lock may be half done, and to run it again only in smaller parts. This adds about 40 tokens by the app's characters-per-four estimate on a load-enabled crewmate; the first mate's fixed prompt is unchanged, and it gets the wake only for a command of its own.

## Served sentence ledger

- Added: On a Mac about to run out of memory, Infinitary stops the largest crew program outside the line or at twice its declared memory, and tells whoever ran it.
- Altered in the load command's help: "only cancel stops a run, and only one of this task's own" is now "cancel stops only a run of this task's own", followed by the limit.
