# Play commits while Google reviews

Every commit the Android release makes to Google Play, the upload's, the listing's and a step's, sends `changesInReviewBehavior` `ERROR_IF_IN_REVIEW`,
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
and the next step of the job,
`node scripts/android-release.ts commit upload` or `commit listing`,
commits it and removes that folder,
since the plugin reopens an edit the folder still names.
A move commits through the script itself, in an edit of its own.

A build and the listing never travel in one request, so a move is never refused because of a listing it sent itself.
A listing sent earlier and still in review does refuse a move or a halt,
as any review does,
so the listing goes only when no build is on its way to everyone ([Sending the Play listing](play-listing-request.md)).

## A replacement

A stopped build's own review is often the one in its replacement's way, so `closed` with `replaces` sends `CANCEL_IN_REVIEW_AND_SUBMIT` instead:
Play drops the running review and reviews the replacement.
The script sends it only for a build that was halted or whose halt was requested (`docs/android/release-steps.md`, "When a build must stop").

## The check

`android.yml`'s checks job runs `node scripts/android-play-handover.ts`,
which runs the plugin's listing and upload tasks and the release script's commit and move against a stand-in for Play on the runner,
reached through a proxy that answers for Play's host,
with a made-up service account.
It sends a build alone and a listing alone, then each again while a review runs, and reads what Play holds after each.
It fails when the plugin commits its own edit,
leaves none for the script,
the script's commit lacks `ERROR_IF_IN_REVIEW`,
a request changes anything it does not name,
or a refused one stops the review,
so a plugin upgrade that changes the handover fails before any upload.
It then runs the real `move` command for each step to everyone, a halt, a resume and a replacement included, as `node scripts/android-play-handover.ts steps` does alone.
It sends nothing to Google.
`tests/android-release.test.ts` runs the script's commits against the same stand-in in every order of four uploads, listings, moves and reviews.
