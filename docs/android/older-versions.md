# Joining on the older Android versions

Every shape runs Android 16 (API 36), the app's target.
Before a Play upload,
and on a request with `older_android` (`docs/testing.md`, "The Android check on request"),
`android.yml`'s `older-android` job also joins a computer on an emulator of each older version the app supports,
Android 10 through 15 (API 29 to 35,
12L included),
one job each.
Nothing ran those versions when two faults that closed the app reached a build:
calls Android 10 through 12L lack,
which closed it at the join link,
and a graphics driver that refuses a context with no surface,
which closes Home on the emulators through Android 14.

Each job runs `JoinActivityJourney` alone, since closing on the way into Home is what those faults did and one emulator per version is what the check costs.
The runner tells that journey to end by holding Home open for 30 seconds with the crew drawn on its empty stage,
and for 30 more after the home key and a return (`HOLD_HOME_SECONDS` in `scripts/android-journeys.ts`).
Before the journey, the runner refuses an emulator of another version, or one that gives an app under 128 MB.
Android 10's image gives 16 MB on the default screen, so the job sets `vm.heapSize` in the AVD's `config.ini` itself: the emulator action's `heap-size` input writes a name the emulator does not read.
The runner leaves the keyboard's settings alone there, as those images' keyboard keeps none where API 36's does and this journey types no key.
A journey that types needs that settled first.

A pass proves that the debug build joins and that Home stays open on that version's emulator.
It does not prove a phone's own graphics driver, or a card's body on Android 10, whose image carries web viewer 74 and leaves the body blank; Play updates that viewer on phones.

When the app's `minSdk` or `targetSdk` moves, the job's `api` list moves with it (`tests/android-older-versions.test.ts`).
