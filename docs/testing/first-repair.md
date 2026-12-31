# A held batch's first repair

Repo rule: this is how this repository repairs a held batch, and no app behavior reads it.
It adds to `docs/testing.md`, "A held batch's repair", and changes nothing the app does with a batch.

Batch #3739 was held three times:
its first repair answered the failure in front of it,
while a report from another task,
written after the batch before it formed,
already named the two test files that failed next.
Batch #3661 was held twice on one journey: its first repair fixed the selector that failed, and the same file then failed a later assertion.
So a repair looks for the likely second failure before it declares its fix.
All of this starts only once a batch is held: nothing here runs before a batch forms, and nobody looks for leads for a waiting change.

## Look for leads

After accounting for every failed test against every change, and again just before declaring the fix, since a report can arrive while the repair works:

1. Take the time the batch before this one formed, from its pull request.
2. List what the held changes,
   and the fix,
   touch that others share:
   the failed test files,
   the test helpers and scripts,
   and each limit a change moves,
   such as a memory or time limit,
   with the tests that sit closest to it.
3. List this project's task reports since that time that name a test file beside one of those files,
   helpers or limits,
   then read each one whole (`infinitary-task-axi tasks --key <key> --field reports`):

   ```sh
   infinitary-task-axi sql --query "SELECT e.key, e.at, e.text FROM v_task_events_v1 e JOIN v_tasks_v1 t ON t.task_id = e.task_id WHERE t.project_key = ? AND e.kind = 'report' AND e.at > ? AND e.text LIKE ? AND (e.text LIKE '%.test.ts%' OR e.text LIKE '%.spec.ts%') ORDER BY e.at" --param INF --param <that time, in milliseconds since 1970> --param "%MiB%"
   ```

   Ask once for each file, helper and limit, in the word a report would use: for a limit the unit it is measured in, such as `MiB`, since a report names the measured value and seldom the setting.
   The failing test's own name is what the search is for, so it cannot be a search word yet.
   `infinitary-task-axi tasks --text` ranks tasks by one passage each and leaves reports out, so it does not replace this list.
4. Note each concrete failure a report names: the test file, the exact version, the run and the measured value.

The repair judges each lead by reading it; no script reads a report's words.
Reports are private: a commit, a pull request, a request's inputs and a public story carry only the test file's path and the tested version, never a report's words.

A lead applies when the held batch carries what made it fail.
It does not when the failure was made on purpose to show a test can fail,
when it was on a version whose cause no held change carries,
or when `main` fails the same way without the batch;
the last still needs its owner named.

## Prove the ones that apply

Use a result that already exists for the exact version before asking for a new one: a file's own line in the batch's logs, or in an earlier focused run.
A result of another version, even one commit away, is a lead and no proof.

For each file still without one, check the held version first, which shows whether the lead is real, and then the commit the repair proposes, which shows whether the fix answers it.
A fix is proposed only once it is committed, and a newer commit needs its own run.

### A unit test file

Request `ci.yml` on `main`, naming the version and up to eight files:

```json
{"ref":"main","inputs":{"focused_version":"<full commit>","focused_files":"src/a.test.ts tests/b.test.ts"},"return_run_details":true}
```

It checks out exactly that commit, so the version's own settings and limits apply.
A branch of this project must hold it (`docs/public-ci.md`, "A check requested by hand"): a fix's commit that is not pushed yet goes to a short-lived `tmp/` branch, deleted once the run ends.
It runs three rounds of each file with the runner and the rules of an edited test ("Where edited tests repeat"), each file apart from the others, so one that fails hides no later one.
A file passes only when it ran in every round, a case of it passed, no round failed and none came too near its time limit.
The run's summary names the commit and each file's answer.

The request on the proposed commit also names each unit test file the fix edits,
and is what runs that file's three rounds:
the branch check of a fix built on the held version skips every test step (`docs/testing.md`,
"A pushed branch"),
and `edited_rounds` would repeat every test file the whole batch edits.
More than eight files take a second request.
A fix built on `main` has those rounds in its branch check, and names only the leads.

It refuses,
before the version's packages install and before any test starts:
a short commit id,
a version no branch holds,
a path that is no unit test file of that version,
a folder,
a pattern,
a journey,
more than eight files,
and a request sent beside another check or on a change's branch.
A file hosted Linux cannot prove is refused once the packages are installed and before any test starts: it needs a Mac or Windows, so ask for the check that reads it there.
It runs one job on GitHub's hosted Linux with a token that only reads, and it never asks a computer's own line for a place.

### A journey

Request `journeys.yml` with the whole file,
never one case or one line,
on the platform that failed ("Journeys on request"):
a file that stopped at its first failed assertion says nothing of the later ones.

```json
{"ref":"tmp/<a few words>","inputs":{"files":"plan-critique.spec.ts","platforms":"linux"},"return_run_details":true}
```

The branch is a short-lived one whose newest commit is an empty commit on the version under test,
so the files are exactly that version's and the run's checks stand on neither the held version nor the fix's.
Delete it once the run ends.
A journey the batch or the fix edits runs its three rounds there, since the request compares the branch with `main` (`docs/testing.md`, "What a task branch requests").

These requests go out while the rest of the repair is being built; nothing waits in line for them.

## Resolve every lead before declaring the fix

Before `infinitary-change-axi check` declares the fix, each lead that was found has one answer, and the repair's report lists them:

- **Fixed together.**
  The held version fails it and the fix is small: it joins the same repair, proved at the proposed commit.
- **Sent back.**
  The held version fails it and the rule in the `batch-repair` skill sends that change back.
- **Does not apply.**
  The report says why, from the list above, or names the run in which the held version passed it.
- **Unresolved.**
  The evidence cannot be had, such as a run GitHub never placed: report what is missing and ask the first mate to coordinate it.
  The fix is not declared as complete while a lead is unresolved.

A failure that came and went on the same version is not answered by a pass: find what it depends on.
Nothing asks for a second run to turn a failure into a pass, and no batch's own run is started again to gather guesses.

## What a focused pass is not

It is a diagnostic.
It writes no status, stands on the commit of `main` that carries the request, and names no batch, so neither the batch, a change's merge nor the branch check reads it.
The repair keeps its code review,
the focused tests its gate runs before the push (`docs/testing.md`,
"A conflict repair's gate"),
its branch check,
its approval,
and the batch's one complete run with every confirm.

`tests/focused-rounds.test.ts` holds which files a request takes and that each gets its own answer;
`tests/requested-version.test.ts` holds what a request refuses,
the one job it starts and the commit it may stand on.
