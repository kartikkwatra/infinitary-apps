# Focused tests beside the heavy-run line

Repo rule: a conflict repair's or a held batch fix's few tests start at once, since the batch waits for them (`docs/testing.md`, "A conflict repair's gate").
`pnpm test --focused <test files>` (`focusedRun` in `scripts/vitest-run.ts`) starts up to `FOCUSED_FILES` (8) test files named by path beside the line,
on one worker,
where the branch is built on a batch's or practice version,
read as `pnpm check:changed` reads its base.
Any other `--focused` run says why and takes its place in the line as `pnpm test` does.
The line cannot see such a run coming, so the limit keeps it small: on the Mac mini one file peaked at 3.1 to 3.2 GiB, a browser file at 3.9 GiB and eight files of `src/core/batches` at 5.2 GiB.
`tests/focused-tests-run.test.ts` drives it over the real task channel and line:
on a branch built on a practice version it runs while the line admits nothing,
and on one that left `main` it waits there.
