# A rerun's job list in a batch's steps

GitHub gives up on an answer after about ten seconds,
and a run's second and later attempts take it longer to list than its first.
Batch run 52654949307 had 94 jobs:
GitHub gave its first attempt's 100 a page in 3 seconds,
and refused its second attempt's 100 or 80 a page with a 502 every time it was asked,
while 60 a page took 9 seconds,
50 took 7 and 25 took 5.
A step that only waits and asks for the same page again never gets it.

So when GitHub answers a page of a run's jobs with a server error,
the step asks at once for the same jobs in pages half as long,
down to 25 (`readJobsInShorterPages`, `scripts/github-patience.mjs`).
GitHub's own link to the next page keeps the shorter length,
so `github.paginate` still reads every job once.
A list GitHub refuses at 25 a page too is waited out or fails like any other read.

These steps read a run's jobs this way:

- The Linux groups' confirms, the `failures` job and the two hosted Mac readings get it with the wait `waitOutGitHub` installs, as does every other step that installs it.
- The watch and `unplaced-jobs.yml` install it alone.
  The watch reads the run again half a minute later anyway,
  and a wait on one failed confirm's log would keep it from seeing the code checks fail.

A step that reads one page without `github.paginate` would get a short list, so list a run's jobs through it.
A request wrapper changes the address in the request's own options:
Octokit hands every wrapper that one object,
so options a wrapper passes on instead never reach GitHub past the wrappers `actions/github-script` adds first.
`tests/helpers/pagedJobs.ts` stands in for both.
