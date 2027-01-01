# Branch-check runner schedule

A push or a branch-check request starts reached-test parts 1 to 4 immediately.
`journeys-list` counts the parts alongside the Windows selection and starts only the selected parts 5 and up, without waiting for code checks.
A reader that counts the parts differently from its selected matrix fails rather than dropping tests.
If the list is unreadable, parts 5 to 8 start and count for themselves; wider parts use the code checks' count, or one runner checks the whole tail from part 9 if both counts are missing.
A pull request has no list: parts 1 to 8 start together and the wider parts wait for the code checks' count.

`browser-tests` runs the browser suite for renderer or browser-test changes in three independent groups balanced by measured file times (`tests/helpers/timeBalancedSequencer.ts`).
A push or branch-check request starts these groups when `journeys-list` selects them or when the list is unreadable.
A pull request starts all three without a list; each stops at its paths step if it has no work.
The sweep balances its browser tests across two groups.
