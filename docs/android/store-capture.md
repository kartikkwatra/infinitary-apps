# The Play listing's capture

## The screens

Each language and screen shape gets a disposable test home of its own (`scripts/phone-test-home.ts --launch`),
which carries the launch video's made-up work in that language:
`tests/helpers/phoneLaunchWorld.ts` stages it and `tests/helpers/launchWords/` holds its words,
one file a language.
The App Store's pictures show the same work in English (`docs/ios.md`, "The pictures").
Nothing in it reaches a real project, account or sign-in.

`PlayListingCapture` joins the installed app to that home, asks it for each picture's stage and takes the picture once the screen shows what the stage says.
A card that arrives folds the sidebar of a flat foldable, so a wide picture opens the sidebar after its card.
The map part draws its own few labels, such as "added", in English in every language.

The status bar shows 9:41 with full Wi-Fi and battery and no notification.
SystemUI forgets that each time it starts, and a hosted emulator can end it during a capture, so the test sets the bar before every picture and fails when it does not show.

Each of Google's four emulator profiles is captured in three jobs, each with a third of the languages (`shareOf`).
The app draws through Vulkan (`debug.hwui.renderer`): through OpenGL the emulator's software GPU repeats strips of a card's page or leaves lines out.
The phone draws at 1080 by 1920 and the tablet at 2560 by 1440.
The white bar at the top of a tablet picture is Android's own window handle, which every app on a tablet has.
A wide display's taskbar can come up over the app, so the test joins by the home's link, not the paste sheet whose Continue the bar covers, and taps the bar away before a picture.
In a right-to-left language accessibility reads the crew scene's places mirrored, so the test drags the scene the other way and presses a crewmate through accessibility.

## The phone pictures

`scripts/play-store-pictures.ts` draws each phone picture: the headline of `packaging/play-store/headlines.json` above the whole screen, in the colors and typefaces of the App Store's pictures.
A longer language's words shrink together until they fit in two lines, and the script fails when they still do not.
Noto draws the letters Space Grotesk has not got.
Tablet and foldable pictures are the screens as captured.

## What the capture waits for

`scripts/android-play-capture.ts` starts no capture until the new emulator's processors have stayed half idle or more for five readings, four seconds apart (`firstBootOver`).
A hosted emulator works on its first boot for up to three and a half minutes after it says it booted.
Android ends an app that cannot finish starting under that work, which the test runner reports as `Process crashed`.

The emulator's own processes can raise a crash or ANR dialog at any moment of a capture.
While one shows, Android leaves the app's windows out of what accessibility reads, so no search finds words that are on the screen.
The waits for the app in front and for a card's words therefore look for such a dialog at every try and press it away, and stop at a dialog of the app itself (`AppInFront`).
A dialog left from the first boot is answered before the test's first press of Home,
which would close it as its Close app does and end the System UI or launcher it names;
the lock screen a fold brings up is dismissed then too (`clearTheWay`).
The Android check's `store-dialog` part raises the launcher's crash dialog and finds the words past it.

## What a failed capture keeps

A failed capture keeps what says why under `failure/<locale>-<shape>` of the job's `play-partial-<profile>-<share>-attempt-<n>` artifact, for three days:

- the screen and its nodes as the test failed (`moment`);
- the emulator's whole log, the crash trace, why each of the app's processes ended, the system's crash records, its windows and the screen, read after the failure;
- the emulator program's own log, beside them.

The job's log prints the crash trace and the process ends, so they outlast the artifact.
