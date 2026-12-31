# Play commits while Google reviews

Every commit the Android release makes to Google Play sends `changesInReviewBehavior` `ERROR_IF_IN_REVIEW`,
except the one that sends a stopped build's replacement to testers ("A replacement").
While Google reviews earlier changes,
such as a production release,
Play then refuses the commit and keeps that review running;
without the value,
Play cancels the review and sends everything for review again.
The refused job fails with Play's reason and deletes its edit, so Play keeps nothing of it, and a new request goes once Google decides.

Gradle Play Publisher's own commit cannot send that value, so `android/app/build.gradle.kts` sets `play.commit` to false.
The plugin then leaves its edit open,
with the edit's id in `android/app/build/gpp/`,
and the next step of the job commits it and removes that folder,
since the plugin reopens an edit the folder still names:
`node scripts/android-release.ts commit upload` in the upload job,
and `node scripts/android-release.ts move` in the move job.

A move sends its listing and its build in one commit.
The plugin puts the listing in its open edit, and `move` adds the build's track to that edit before it commits.
A listing committed first would be in review, and Play would refuse the build's commit after it until Google decided.
A move Play refuses, or one whose build the internal track lacks, therefore sends no listing either.

## A replacement

A stopped build's own review is often the one in its replacement's way, so `closed` with `replaces` sends `CANCEL_IN_REVIEW_AND_SUBMIT` instead:
Play drops the running review and reviews the replacement.
The script sends it only for a build that was halted or whose halt was requested (`docs/android/release-steps.md`, "When a build must stop").

## The check

`android.yml`'s checks job runs `node scripts/android-play-handover.ts`,
which runs the plugin's upload and listing tasks and the release script's `commit upload` and `move` against a stand-in for Play on the runner,
reached through a proxy that answers for Play's host,
with a made-up service account.
The stand-in keeps each committed change in review until the check says Google decided, and refuses a commit made meanwhile with Google's own error.
The check fails when the plugin commits its own edit or leaves none for the script,
when the script's commit lacks `ERROR_IF_IN_REVIEW`,
when a move takes more than one commit,
or when a refused move cancels the running review or leaves anything behind.
A plugin upgrade that changes the handover therefore fails before any upload.
It then runs the real `move` command for each step to everyone, a halt, a resume and a replacement included, as `node scripts/android-play-handover.ts steps` does alone.
It sends nothing to Google.
`tests/android-release.test.ts` runs the script's commits against the same stand-in in every order of four uploads, moves and reviews.
