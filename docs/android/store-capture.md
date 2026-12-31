# What the store capture waits for, and what a failed one keeps

`scripts/android-play-capture.ts` starts no capture until the new emulator's processors have stayed half idle or more for five readings, four seconds apart (`firstBootOver`).
A hosted emulator works on its first boot for up to three and a half minutes after it says it booted.
Android ends an app that cannot finish starting under that work, which the test runner reports as `Process crashed`.

The emulator's own processes can raise a crash or ANR dialog at any moment of a capture.
While one shows, Android leaves the app's windows out of what accessibility reads, so no search finds words that are on the screen.
The waits for the app in front and for a card's words therefore look for such a dialog at every try and press it away, and stop at a dialog of the app itself (`AppInFront`).
The Android check's `store-dialog` part raises the launcher's crash dialog and finds the words past it.

A failed capture keeps what says why under `failure/<locale>-<shape>` of the job's `play-partial-<profile>-attempt-<n>` artifact, for three days:

- the screen and its nodes as the test failed (`moment`);
- the emulator's whole log, the crash trace, why each of the app's processes ended, the system's crash records, its windows and the screen, read after the failure;
- the emulator program's own log, beside them.

The job's log prints the crash trace and the process ends, so they outlast the artifact.
