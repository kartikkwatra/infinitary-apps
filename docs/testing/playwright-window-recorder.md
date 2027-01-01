# Playwright's window recorder in CI

A journey that records its window needs Playwright's FFmpeg build, which installing the dependencies does not fetch.
Every job that runs journeys installs it through `.github/actions/window-recorder`,
after `.github/actions/linux-desktop` on Linux,
and never runs `playwright install ffmpeg` itself (`tests/workflow-hygiene.test.ts`).

The action asks the project's Playwright where the build goes (`playwright install --dry-run ffmpeg`) and keys the Actions cache on the system,
the processor and the build's revision,
which that folder's name carries.
A machine that already keeps the build skips the restore.
Otherwise it restores the build under `.actions-cache/window-recorder`,
a path relative to the job's workspace,
and moves it to Playwright's own cache folder before `playwright install ffmpeg` runs,
which then finds it installed and downloads nothing ("One cache path on every runner" in `docs/testing.md`).
A miss saves the build the install fetched in a step of its own, so a job whose journeys fail still fills the key.

So a batch's Mac lanes and its Mac confirm job on GitHub's Macs reach Playwright's download hosts only when `main` has saved no entry for the build.
A held batch's Mac confirm job once lost all three of its rounds when neither `cdn.playwright.dev` nor `playwright.download.prss.microsoft.com` resolved.
A batch's own save is read only by that batch, since the Actions cache scopes an entry to the branch that saved it and its default branch.

`tests/window-recorder-action.test.ts` runs the action's steps with the project's Playwright on a virtual Mac's folders and on GitHub's Mac's,
with every download host pointed at a port nothing listens on:
a restored build installs,
and none restored fails.
