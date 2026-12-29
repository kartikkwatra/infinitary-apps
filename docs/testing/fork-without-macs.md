# A fork without Mac or Windows 11 checks

GitHub rarely has a free Mac for the fork `kartikkwatra/infinitary-apps`, and a Mac job it never places is cancelled, which holds the change or the batch that asked for it.
The fork's owner chose to merge without them, so a fault only the Mac app shows is not caught there before a merge.
The fork also has no Windows 11 machine, so a job that asks for one waits until GitHub cancels it.
Its owner chose to merge without the two fresh Windows 11 checks too, so a fault only the installed Windows app shows is not caught there before a merge.

- Its merge batch leaves out every Mac lane: `batch-checks.yml` passes `no_mac` to `verify.yml`, which then runs the code checks alone in its lane matrix, beside every Linux test and journey group.
- Its merge batch builds the Windows installer and runs the Windows-only tests, then stops there: `batch-checks.yml` passes `hosted` to `windows.yml`, which skips the fresh Windows 11 checks.
- Its branch check requests an edited journey on Linux alone: `ci.yml` sets `NO_MAC` for `scripts/journey-status.ts`.

Each reads the repository's name, so every other copy of the project keeps these checks.
The fork's check on `main` and its check of an outside pull request still ask for their Mac lanes.
