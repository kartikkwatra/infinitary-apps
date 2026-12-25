# The closed task's programs test's budget

`src/core/tasks/taskGroupPrograms.integration.test.ts` starts real detached servers and their connections, read through `ss` and `/proc` on Linux, in a folder laid out as a task's systemd group.
It covers the programs a close ends, leaves and names.
Its budget is 10 s; its slowest case on Linux takes under 3 s.
