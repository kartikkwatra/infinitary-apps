# Callers /proc hides on Linux

On Linux, where /proc hides other accounts' programs (its `hidepid` option), every caller's chain of parents ends at a program the app cannot see, the system's first one at the latest.
So every request to `infinitary-axi` is refused, as one whose caller the system could not name.
The refusal names that setting and the administrator's way out,
mounting /proc without it or with `gid=` naming a group the account is in,
instead of asking to run the command again,
which could never help (`callerOf` in `src/core/placed/loopbackCaller.ts`,
`HIDDEN_CALLERS` in `src/core/axi/commandDoor.ts`).
The app reads the setting from the process table alone: a table without the system's first program, number 1, is one that hides the administrator's.
A hidden parent is never read as the person's, since a program the app started can hide behind one, such as sudo in a crewmate's shell.
`src/core/axi/callerRefusal.test.ts` checks both readings.
