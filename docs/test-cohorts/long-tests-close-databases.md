# Long tests let their memory go as they run

The app compiles a statement each time it runs one.
SQLite holds a statement's memory outside the JavaScript heap, where V8 does not count it, so little prompts V8 to collect it.
The better-sqlite3 package frees what V8 has collected only on a later turn of the event loop, and awaiting a promise never reaches one.
A test file that checks thousands of cases therefore kept most of what they compiled, 2 to 7 GB in the longest files.

`freeSpentMemory` (`tests/helpers/spentMemory.ts`) collects and takes that turn once the file has grown its worker by 512 MiB,
then after each 64 MiB more, or once the JavaScript heap has grown 512 MiB since the last collection.
Until then it costs a memory reading.
Linux keeps what a collection frees with the process, where the next cases use it again, so the step has to be small: each one adds to the peak.
For the same reason the worker's size alone cannot say when to collect: it stays as it is while the heap fills with garbage again.
A setup file calls it after every test, so a file of many tests needs nothing of its own.
A test that checks thousands of cases calls it after each case, as `src/core/tasks/stepWaits.test.ts` does.

- Cases that can share a database a few hundred at a time close it and open a fresh one, as `src/core/tasks/stayHolder.bounded.test.ts` does, since rows still in use are never let go.
- Closing a database is not enough alone: better-sqlite3 keeps its own part of each statement until that later turn.
- A helper that makes one thing per case and stops it when the test ends registers one hook for the test and holds the things weakly,
  as `tests/helpers/cardServiceHarness.ts` does.
  Vitest keeps an error with each hook, and V8 keeps the objects in that error's stack,
  so a hook per case kept every case's database until a long test ended,
  and no collection frees what is still held.
- A case that spies on what it built restores its spies before the call, as `src/core/orchestrator/readyGo.bounded.test.ts` does, since a spy keeps the object it is set on.
- A spy that outlives a case is cleared between cases, as `tests/helpers/ownBatchesHome.ts` does for each home,
  since it keeps every call's answer, and a refusal's stack keeps what asked.
- A test that takes no turn is never stopped by its time limit, so one that starts to take them needs a limit that fits its work on the hosted runner.
- A case that leaves timers on the fake clock clears them before the call, as `src/core/orchestrator/commandWaits.test.ts` does, since each one keeps what it would run.
- A file whose cases relay rows of many megabytes makes the limit they cross smaller where every size it checks is counted from that limit,
  as `src/core/orchestrator/crewSteer.frameRefusal.test.ts` does.
  One that needs the real size calls `collectLongStringsOfRows` (`tests/helpers/longStrings.ts`) once,
  as `src/core/orchestrator/crewSteer.delivery.test.ts` does:
  one step of the app reads such a row many times over,
  and no call between steps can reach what it leaves.

A file that still holds more than its share fails by name on Linux (`docs/test-cohorts/file-memory-share.md`).
