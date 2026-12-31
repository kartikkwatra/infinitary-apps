# Sending the Play listing

The store listing goes to Google Play in a request of its own, apart from every build (`docs/android.md`, "The listing").

A listing request sends a reviewed listing and nothing else: dispatch `android-release.yml` with `listing_run`, the id of the capture's run, and leave every other field as it is.
It asks the captain first.
Once Google approves it, the listing waits for Publish in Play Console, which the crew presses on the captain's yes when the overview lists nothing else; it needs no `publishable` request.
It sends exactly the files that run kept, never the checkout's own words or graphics, and touches no track.
It takes only a passing capture requested from `main`, and refuses a run that keeps two listings, as one does when all of it ran again after it passed, since nothing tells which was reviewed.
GitHub keeps a capture for 14 days; the request refuses an expired one and says to capture again.
It also refuses missing or over-limit text,
a missing headline or one that names a price,
incomplete picture sets,
phone pictures that are not 1080 by 1920,
tablet pictures that are not 2560 by 1440,
and foldable sets without a 1:1 inner, 4:3 inner landscape and 10:16 outer portrait image in every language.
Google reviews a listing as it reviews a build,
and while it reviews one,
Play refuses the other ([Play commits while Google reviews](play-commits-in-review.md)),
so the crew sends the listing only when no build is on its way to everyone (`docs/android/release-steps.md`).
