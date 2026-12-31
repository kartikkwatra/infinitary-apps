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
Three steps do so:

- `pnpm check` (`scripts/check.ts`) runs its failed steps again (INF-16989).
- The tests a change reaches (`runReach` in `scripts/unit-repeats.ts`) run each failed Vitest run again, whole, since its report leaves out an error no test caught.
  Edited test files start their three rounds over when the first round failed; a later round's failure gets no second try, since the first passed on the same files.
- The browser tests name `setsid --wait node scripts/stale-version.ts bash -e {0}` as their step's shell, as any other step can; `setsid` gives the tests [a session of their own](step-own-session.md).

The rest holds for all three:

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
