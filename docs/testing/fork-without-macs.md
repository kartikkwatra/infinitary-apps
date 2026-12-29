# A fork without Mac checks

GitHub rarely has a free Mac for the fork `kartikkwatra/infinitary-apps`, and a Mac job it never places is cancelled, which holds the change or the batch that asked for it.
The fork's owner chose to merge without them, so a fault only the Mac app shows is not caught there before a merge.

- Its merge batch leaves out every Mac lane: `batch-checks.yml` passes `no_mac` to `verify.yml`, which then runs the code checks alone in its lane matrix, beside every Linux test and journey group.
- Its branch check requests an edited journey on Linux alone: `ci.yml` sets `NO_MAC` for `scripts/journey-status.ts`.

Both read the repository's name, so every other copy of the project keeps its Mac checks.
The fork's check on `main` and its check of an outside pull request still ask for their Mac lanes.
