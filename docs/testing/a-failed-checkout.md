# A checkout GitHub refuses or leaves hanging

Every checkout in every workflow ends within a few minutes however GitHub fails it, waits until GitHub takes the job's token, then checks out once more.
Three faults have each failed a job that ran none of its checks:

- GitHub refused the token.
  A release lost seven of its eight Linux package checks at `actions/checkout`:
  GitHub answered "Repository not found." to every job's token for about three minutes,
  while its status page reported no incident.
- The fetch hung.
  A docs site check and an Android journeys job printed nothing until their own time limits, 15 and 45 minutes, and two more fetches ended only after about an hour, when GitHub closed the connection.
- GitHub could not be reached.
  A container check's three tries each waited about 135 seconds for a connection, and the job failed after seven minutes.

`actions/checkout`'s own retry is three tries about 12 to 20 seconds apart, which cannot be changed, and it starts only once a fetch fails.
A failed main check is never run again, and a failed job holds its batch.
A job's first checkout cannot use a local action, since nothing of the project is on disk yet, so each checkout carries its patience in three steps of its own:

1. The checkout, with an `id`, `continue-on-error: true` and a `timeout-minutes` of at most 5, or 10 when it fetches the whole history with every file (`fetch-depth: 0` and no `filter`).
   Of about 1,400 healthy checkouts, those took up to 277 seconds and every other one up to 124.
2. "Wait until GitHub takes the job's token", which runs only after the checkout failed.
   At a step's time limit the runner ends the program the step started and,
   on Linux and a Mac,
   leaves the git that program started running,
   so the wait first ends each git process at work in the job's folder,
   and no other.
   It then asks the address the checkout's fetch reads (`info/refs?service=git-upload-pack`) with the job's token,
   as the checkout sends it,
   every 15 seconds for up to 10 minutes,
   naming each answer in the log (`000` when nothing answered).
   The token reaches curl on its input, never its command line.
   A failure the token did not cause, such as a hung fetch or a missing commit, gets an answer at once, so the checkout is tried again at once.
   Once its patience is spent it leaves a warning and lets the checkout try anyway.
   In a job whose default working directory is its checkout, it runs from the runner's temporary folder.
3. The same checkout again,
   under the same condition,
   with the same inputs (YAML aliases of the first's `with`,
   or its `env` and `run` for a plain Git checkout) and the same time limit,
   without `continue-on-error`,
   so a second failure still fails the job.

Ten minutes is over three times the one refusal seen.
A job's own time limit leaves room for the hung checkout, the whole wait, the second checkout and five minutes of work: at least 25 minutes, or 35 with a 10 minute checkout.
A fetch of `main` beside a checkout (`batch-checks.yml`) takes the same three steps.
The step that checks a branch holds a requested version (`docs/public-ci.md`) has the time limit alone, since its request can be sent again.
The wait's script is a YAML anchor in each workflow file (`&wait-for-token`), the same text in every file.
`ci.yml`'s `job-order` job writes it out again, since `scripts/job-order-status.ts` reads an alias there as a change of the whole file.

Nine workflows also set `GIT_HTTP_LOW_SPEED_LIMIT` and `GIT_HTTP_LOW_SPEED_TIME`,
so git itself gives up on a download that averages under 1,000 bytes a second for a minute,
and the step's own next try starts.
That limit counts only once a connection is up and a request is under way:
git with GitHub's Ubuntu libraries waited 300 seconds,
curl's own limit,
on a server that took the connection and never answered its TLS handshake,
and it waits for as long as a few thousand bytes keep arriving each few seconds.
The jobs that printed nothing had this limit set, and their logs do not show which of these held them.
So the step's time limit is the one that ends every hang.

`tests/workflow-hygiene.test.ts` holds every checkout to the three steps and their limits.
`tests/checkout-patience.test.ts` runs the wait against a stand-in for GitHub's git address that refuses first, and the three steps over a fetch that hangs and outlives its step.
