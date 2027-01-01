# The public release on Google Play

The app is public on Google Play: [Infinitary](https://play.google.com/store/apps/details?id=com.getinfinitary.app), for Android 10 and later.
The closed test stays open beside it, for builds ahead of the public.

Managed publishing is on in Play Console,
so an approved change to the closed test, production or the store listing,
from the workflow or the Console,
reaches nobody until someone presses Publish changes there;
the internal track is outside it.
Publishing a build to testers needs a `publishable` request that passed;
publishing it to everyone needs the captain's choice as well ([From testers to everyone](release-steps.md)).

The app's declarations, such as Data safety, are kept in Play Console, not in this repository.
In the Data safety form,
**Save** queues the change to be sent for review;
**Save as draft** stores the answers and queues nothing.
The icon and feature graphic carry Play's AI-generated label,
set in Play Console,
so after a listing request ([Sending the Play listing](play-listing-request.md)),
check that both still carry it.

Android vitals updates about once a day, and shows rates only once enough people run the app.
