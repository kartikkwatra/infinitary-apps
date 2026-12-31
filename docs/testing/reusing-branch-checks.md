# Reusing a full manual branch check

The expensive Linux jobs on a push stop after the base step when an earlier `ci.yml` request with `branch_check: true` already passed at the exact pushed commit and the same change base.
The base step reads GitHub's completed, successful manual runs of that commit in this repository, then reads the jobs of the winning attempt, not jobs carried over from a failed attempt.
The code checks, reached tests, browser groups, build and journeys list record their full scope in a step only for a manual branch check that leaves none of those jobs to a batch or practice version.
Reuse requires those steps to have passed, including every listed test part.
The code checks also match the version of `main` and the size base that the manual check read, so a new rule on `main` can still fail the push.
If the code checks have to run, they still place any extra parts of a wide change.
Each job list reads at most three pages.
An incomplete, failed, unreadable or partial record gives no proof; neither does a pull request.
The lookup waits at most five seconds and never writes a status.
The usual push jobs still report success and link the manual run that proved them.
The journeys list still reads the current holds and starts the checks that only a push can request.
The swept batch still runs its own checks on the combined version.
