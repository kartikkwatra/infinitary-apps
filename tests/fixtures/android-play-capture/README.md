# Play listing capture

`pictures.tar` is a folder of the kind `PlayListingCapture` leaves under the app's `files/play-listing`, here a PNG and a text file (`1_home.png`, `1_home.txt`), archived as ustar by `tar` with an app user's owner.
The PNG is `packaging/build/linux-icons/48x48.png`, a real picture small enough to keep; the capture's own pictures are full-screen and are not kept in the repository.
`tests/android-play-capture.test.ts` reads it as the whole stream the emulator sends and cuts it short as a dropped adb link does.
