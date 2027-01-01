# The signed first commit tests

`src/core/workspace/firstCommitSigning.bounded.test.ts` runs every case of the rule that a new project's first commit is the person's and signed when their git signs and names them,
or the app's unsigned commit with a reason,
a real git project and an SSH key of its own a case.
Its budget is 10 s per case (Mac slowest case 1.6 s, the signer that never answers with its 1.5 s limit, on a loaded host).

It clears the `GIT_CONFIG_COUNT` settings the test run holds signing off with (`tests/helpers/runnerGitSettings.ts`),
gives each case its own git settings, home and temporary folder,
and offers no key or agent of the person's own.
