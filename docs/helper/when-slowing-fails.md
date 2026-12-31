# When slowing the crew fails on Linux

Task programs on Linux share one memory ceiling, and at 90% of it the kernel slows them all rather than stopping one (`docs/helper.md`, "Task programs in groups of their own").
Past that point (`MemoryHigh`) it only ever slows.
A crew whose own memory is past it with its swap full can stay slowed for as long as its programs live,
every task's program code dropped and read again.

- **How the app sees it.**
  The watch that reads every task's group each five seconds judges it (`easeCrew`, `src/core/placed/crewMemory.ts`).
  Only new `high` or `max` events in `memory.events.local` count toward relief: reclaim inside a task is not pressure at the crew limit.
  The watch looks for 30 seconds of continuous pressure with own memory (`anon` and `shmem` in `memory.stat`) above 80% of the ceiling and either of two signs.
  One is all of the crew's non-idle work stalled on memory at once for at least 15% of that time (`full` in `memory.pressure`).
  The kernel does not count idle programs,
  so a heavy task that keeps stalling can meet this sign, and be limited, while every other task sleeps.
  The other is sustained rereading of evicted files (`workingset_refault_file` in `memory.stat`, at least 1,000 pages per second between each pair of readings).
  This counts only with less than 5% of the ceiling in droppable files and kernel caches at every look and at most a fifth of swap free.
  After a lift, pages coming back from swap can leave programs competing for the last few pages at the ceiling.
  Then less than 5% of the ceiling free also counts in place of tight swap.
  Each sees what the other misses.
  The stall can read near zero while another program keeps running beside the stuck ones, and swap says nothing where a container's limit keeps programs from it.
  Low file cache and tight swap alone do not establish a stall.
  Neither sign proves a freeze: a program whose peak lasts longer than the 30 seconds can meet either, and be limited, although the peak would have ended by itself.
  After 30 seconds that meet neither, the watch sets no new limit and judges the next 30.
- **What it does.**
  It sets `MemoryMax` for the one task that holds the most,
  on the `infinitary-crew-<task>-relief.slice` its programs run in,
  then moves the crew's `MemoryHigh` up to the ceiling (`liftCrew`,
  `src/core/crewGroups.ts`).
  If the task limit command times out, the watch can resume the lift once it sees that cap in `memory.max` during the same sustained pressure.
  The other tasks get half of the ceiling's last tenth to run in.
  That task gets what is left, which can be less than it holds already.
  The kernel then pages that task out, and stops a program of its own if it still needs more; its crewmate hears that as any other stop.
  If the watch detects another failure it targets the largest task again.
  Tasks already capped at the floor or holding no more resident memory than that floor cannot yield more room, so they do not compete for that choice.
  A repeat lowers an existing limit by at least 5% of the crew ceiling unless it reaches the 1 MiB floor.
  The 30 seconds measure pressure, not time to recovery.
- **When it ends.**
  Once the crew's own memory is at 80% of the ceiling or less, `MemoryHigh` goes back to 90% and the task's limit comes off.
  A limit that an app that quit meanwhile left goes the same way.
  The watch compares `memory.high` with `memory.max` because systemd can apply a change after the command times out.
  Admission and the watch both follow a lower hard ceiling even then.
  Only a ceiling refresh changes the crew’s hard and swap limits after startup.
- **A limit a person sets.**
  `systemctl --user set-property infinitary-crew-<task>.slice MemoryMax=…` limits one task by hand.
  The app never writes to that slice, only to the `-relief` slice inside it, and the kernel keeps the task's programs to the lower of the two limits.
  So the limit the app takes off is always its own, and a person's stays as they set it, one they change during the relief included.
  A limit set by hand on the `-relief` slice counts as the app's and comes off.
  A program that an earlier version of the app started runs beside the `-relief` slice, not in it, so the app's limit does not hold it.
  Where the task that holds the most has such a program, also beside newer ones, the watch limits no task and leaves the crew slowed.
- **What it covers.**
  Every program in the crew slice, whether or not it asked the heavy-run line, a program that fills in-memory files included.
- **Beside systemd-oomd.**
  Where systemd-oomd watches the crew slice ([Linux's memory guard and the app](memory-guard.md)) it can act first:
  Ubuntu's waits 20 seconds above its limit, and this watch 30.
  Where it does not, this watch can still relieve a stall it detects,
  and the kernel can still stop programs by itself once the crew reaches its ceiling.
- **What it cannot do.**
  Two limits hold a lifted crew: the one task's own, inside which the kernel stops only that task's programs, and the ceiling every task shares.
  Where the other tasks grow past what is left under the ceiling, the kernel chooses across all of them.
  It chooses by the memory a process maps, and a program can fill files in memory without mapping them.
  So the task of a program that fills them can lose its model client before that program.
  Files left in a folder every program shares, such as `/dev/shm`, stay after a stop, and then only the other tasks' room is won back.
  A task that writes or reads many files can also slow the others for seconds at a time,
  since the kernel pages out their idle memory to keep files;
  it can still free those files,
  so that is not a slowing that failed.
- **Missing kernel counters.**
  Without `memory.events.local` the watch cannot separate task pressure from crew pressure, so it does not lift the crew.
  Without `workingset_refault_file` only the stall sign can trigger relief,
  so the watch does not act on a freeze while it stalls the crew for less than 15% of the time.
  A Linux kernel can run with pressure accounting off (`psi=0`, or built without it), and then has no `memory.pressure`.
  The rereading sign works there too, including on a computer with no swap, if the kernel supplies that counter.
  Left out is a container there whose own limit keeps its programs from the computer's swap, because nothing the app reads tells that swap from free room.
  A crewmate there does not hear that its programs are slowed, only that one was stopped.

`src/core/placed/crewMemory.test.ts` replays a real kernel's readings through the watch, and `src/core/crewGroups.test.ts` holds the order the limits are set in.
