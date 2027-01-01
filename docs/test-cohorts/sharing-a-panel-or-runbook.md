# The budgets for sharing a panel or runbook

These rows belong to the table of budgets in `docs/test-cohorts.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `src/core/listings/sharePublish.integration.test.ts` | real git and a stand-in GitHub of bare repositories on disk | 60 s |
| `src/core/listings/shareStopped.bounded.integration.test.ts` | the same, 73 shares stopped and finished from one prepared draft | 60 s each |
| `src/core/listings/sharePictures.bounded.integration.test.ts` | the same, 50 panels checked and drafted, half beside a listing published once for the file | 60 s each |
| `src/core/listings/shareCommand.integration.test.ts` | the same, with the real gateway | 60 s |
| `src/core/listings/shareVersion.integration.test.ts` | the same, a new version from each side's changes | 60 s |
| `src/core/listings/bringIn.integration.test.ts` | the same, GitHub's changes worked into a person's own copy | 60 s |
| `src/core/listings/bringRules.bounded.integration.test.ts` | the same, one panel of 144 files through six bringings and their versions | 300 s each |
| `src/core/listings/bringStopped.bounded.integration.test.ts` | the same, one click stopped before and after each of its writes and finished | 60 s each |
| `src/core/listings/versionRules.bounded.integration.test.ts` | real git merging a few thousand small files, eight at once | 300 s each |
| `src/core/listings/newVersionOffers.bounded.integration.test.ts` | real git and the stand-in GitHub, 31 histories of one panel, four at once | 180 s |
