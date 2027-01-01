# The budget of the window recorder action's test

This row belongs to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/window-recorder-action.test.ts` | bash and the project's own Playwright running the action's steps on two runners' folders, with a stand-in FFmpeg build and no reachable download host | 40 s (Mac, up to six Playwright starts a case at 0.6 to 0.9 s each) |
