# One reading for a call about a change

Each `inf:working-copy:status` starts about 28 programs on the computer holding the copy,
and `prepare_change`,
`open_change` and `show_merge_card` each need to know several times which commit is checked out (issue #2711).
A call reads that once and shares the answer until it settles (`withCopyReadings`, `src/core/workspace/copyReadings.ts`), for a working copy on the home too.
It brings the branch home only when the commit it read is not already there.

A step of the app that can change a working copy drops the task's readings as it begins and as it ends (`changingCopy`).
On another computer that is every order that is not a read, except the bundle.
On the home it is a rebuild's move to its new branch and an artifact's write.

What the crewmate commits meanwhile cannot be seen that way.
So the last check before a merge card reads the working copy again (`readAgain`, `ChangePresentations.completion`), and `check_change` and the merge itself share nothing.

`src/core/workspace/copyReadings.bounded.test.ts` runs every order of six reads, changes and ends.
