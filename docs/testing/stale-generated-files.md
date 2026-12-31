# A stale generated file on a batch's or practice version

A batch's or practice version can hold a stale copy of a file a generator writes.
Two of its changes each wrote the file from their own base, and a clash only in generated files keeps one copy (`docs/forge.md`, "A clash only in generated files").
The batch's first job writes such files again (`docs/testing.md`, "The swept batch"),
but a practice version never runs that job,
and a change can be told to rebuild on a batch's version before the job has run on it.
Such a version fails `pnpm check` by itself, and so does every branch built on it.
It can fail a test too: one compares the served words with their fingerprints in `src/core/prompts/wording.generated.json`, which a version held stale once two changes had reworded them.

So on a branch the branch check measures from such a version,
a failed step runs the batch's generators in its own checkout,
then runs what failed once more (`scripts/stale-version.ts`).
Nothing is committed, and a `Generated files written again` notice names the files.
Four steps do so:

- `pnpm check` (`scripts/check.ts`) runs its failed steps again (INF-16989).
- `Languages on main` (`scripts/languages-on-main.sh`) runs its four checks again in the checkout it reads,
  the branch merged onto `main` ([A pushed branch](../testing.md#a-pushed-branch)),
  and the generators write there too.
  It needs this once `main` has moved past the version,
  since `pnpm check` wrote the files again only in the branch's own checkout (INF-22513).
- The tests a change reaches (`runReach` in `scripts/unit-repeats.ts`) run each failed Vitest run again, whole, since its report leaves out an error no test caught.
  Edited test files start their three rounds over when the first round failed; a later round's failure gets no second try, since the first passed on the same files.
- The browser tests name `setsid --wait node scripts/stale-version.ts bash -e {0}` as their step's shell, as any other step can; `setsid` gives the tests [a session of their own](step-own-session.md).

The rest holds for all four:

- What fails for another reason fails again.
- When the generators change nothing, nothing runs again, so a failure that comes now and then is not hidden.
- A branch measured from where it left `main` still fails on a stale file.
- A check one of the tests starts writes nothing, since the tests beside it read the same files.
- A plain `ci.yml` request names no version, so its `pnpm check` still fails on one: ask for the typecheck as below.
- An error the first try annotated stays on the run's page, though the job passed.

The generators read the review records since the branch left `main`, but the test jobs take `main`'s ref and the history away before their tests.
So the base step keeps that commit in the ref `refs/infinitary/left-main` on a branch built on a version,
and the second try gives the generators both back, then takes them away again before a test runs.

Journeys, the critical path and the Windows-only tests get no second try: the first two run an app already built with the stale file.
The one stale file that stops such an app is completed before the build reads it, as the next section says.

## The migration order

Repo rule: a run completes `src/core/storage/migrationOrder.generated.ts` itself before it loads the core (`completeMigrationOrder` in `scripts/migration-list.ts`).
A version holds a step's file and not its line in two ways:
a change rebuilt on a version leaves the file as that version holds it ("In a rebuild's own commit" below),
so its own new step comes without a line;
and a clash between two changes that each add a step keeps one side's copy.
The core then starts without what the step makes.
An app built on one such version stopped with `no such column: batch_names_json`,
and 31 of the 33 tests in `src/core/core.boot.test.ts` failed on every branch built on another (INF-24094).

These write the missing lines, in the order the batch's first job would, and name the steps they added:

- the build and `pnpm dev` (`electron.vite.config.ts`), so also the journeys, the critical path and the container checks, which each build the app in the checkout they run from;
- every Vitest run (`vitest.config.ts`);
- the phone checks' test homes (`scripts/phone-test-home.ts`, `scripts/test-phone.ts`);
- the replay gate (`scripts/replay-captain-session.ts`).

They write the file itself because a run's processes load the core in several ways, and one that knows fewer steps refuses a database another made.
So a local run on such a version leaves the file changed: leave it out of the commit, and `git checkout` it before a rebase.

The install and `pnpm check` complete nothing, so a branch measured from where it left `main` still fails on a step without its line.
The order is the batch's as long as the version's copy starts with `main`'s steps, which a copy taken whole from `main` or from the batch does.
`tests/migration-order.test.ts` checks that for every such version of up to four steps, and that the build's and the tests' configurations write the file.

## The typecheck on a version

Repo rule: a push of a branch built on such a version leaves the typecheck to the batch.
A rebuild that owes one ([A conflict repair's gate](../testing.md#a-conflict-repairs-gate)) makes one request, on its own branch once its branch check has ended:
`POST /repos/{owner}/{repo}/actions/workflows/ci.yml/dispatches` with `{"ref":"<branch>","inputs":{"branch_check":"true"}}`.
Its code checks run the typecheck beside the steps the push ran.
They know the version, so their `pnpm check` gets its second try and a stale file leaves no failed check.
The typecheck itself gets none, since no stale file read so far failed it (INF-21572, INF-21596).
Made on another branch at the same commit, such as a `tmp/` one, the request runs every step instead ("A pushed branch" in `docs/testing.md`).

## In a rebuild's own commit

A change rebuilt on such a version leaves a file `.gitattributes` marks `linguist-generated` as the version holds it, in a clash too, even when its own sources change what it holds.
Running its script there would put the other changes' output in its commit, and reverting that commit alone would then leave `main` out of step.

Any other generated file is regenerated with its script, as on `main`.

A file carries that mark only when the batch can write it again, since the mark is what lets a combine keep a stale copy.
The workflow stand-ins are not marked: the batch's push signs in with its run's token, which GitHub lets change no workflow file ([The job order stand-ins](job-order.md)).

## Why only after a failure

The generators take about 40 seconds, and of 90 branch checks read on Dec 27, 2026, 28 ran on such a version and none of those failed.
