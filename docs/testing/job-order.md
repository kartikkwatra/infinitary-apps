# The job order stand-ins

A change to the jobs, needs, conditions or outputs of `release.yml` or `batch-checks.yml` runs a stand-in of that workflow on GitHub before it merges.
Only GitHub says which jobs a condition starts.
A test's own copy of that rule passed while alphas 249 to 252 published nothing: a new stable-only job made GitHub skip every job behind it on an alpha.

`scripts/generate-job-order.ts` writes the stand-ins: `release-job-order.generated.yml`, `batch-job-order.generated.yml` and `job-order-called.generated.yml`.
`pnpm check` refuses a stale one, so run the script after such an edit.
Each job keeps its id, needs, condition and outputs.
Its steps only write the outputs the caller gives, a called workflow is one empty job, the `stop` jobs are left out, and `github.ref` is the caller's to give.

## A job told to fail

A job the caller tells to fail skips, and the conditions behind it read its result as `failure`.
A real failure would turn the change's own check red, and GitHub reports a failure it tolerates (`continue-on-error`) as `success` to the jobs behind it.
A skip makes `success()` false behind it as a failure does.
`failure()` would tell the two apart, so the generator refuses a condition that calls it.

## What runs, and when

The branch check's code checks ask for the stand-ins when the version changes one of them, their generator, `scripts/check-job-order.ts` or `ci.yml`.
A branch built on a batch's version skips them, and the batch's own checks run none.
`ci.yml` then runs a rolling alpha, a stable, an alpha whose Linux packages fail, and a batch whose hosted Mac lane needs its retry.
`Job order (Linux)` compares which jobs ran and skipped with each kind's list.
A new job joins the list of each kind that must run it, in `ci.yml`'s `job-order` job; a kind that skips it needs no edit.
The stand-ins run where the branch check's jobs do, GitHub's hosted Ubuntu in this project, about five minutes of job time in all.

## What they do not say

They say nothing about what a step does or about the jobs inside a called workflow.
They say nothing about how secrets behave, such as an output GitHub drops for looking like part of one.
