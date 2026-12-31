# The ports an Android journey's bridge opens

Repo rule: this is how this repository's Android check reaches its test home, and no app behavior reads it.

The bridge (`EmulatorLoopbackBridge` in the kit's test fixtures) listens on the emulator at the computer's own port numbers,
because the join link a journey opens names them.
So a port a journey needs must be free on two machines.

A listener that asks for any port, as port 0 does, is not enough.
Android gives an app that asks for any port one of 32768 to 60999,
and Linux gives a listener on the computer one of the same numbers.
On the Android 11 to 14 images one or two of those ports are held on 127.0.0.1 from the emulator's first minute,
on Android 13 and 14 by YouTube and YouTube Music,
so a journey could be dealt a port one of them held.

Every listener a journey dials takes its port from `claimedPort` (`tests/helpers/claimedPort.ts`) instead,
whose 20000 to 25999 lie below both ranges.
`deviceScript` (`scripts/android-instrument.ts`) refuses to start a class whose home names any other port,
so a listener that forgets fails its first run and not one run in hundreds.

A bridge that cannot open a port quits, and prints the port and the reason to `bridge.log`.
`app_process` alone would send them only to the device's log.
The class then never starts:
the runner prints the bridge's words in the job's log,
and keeps the emulator's whole log beside the class's results as `device-log.txt`,
which shows the apps that had started by then.
A port the home lists mid-journey that cannot be opened is named in `bridge.log` once, and the bridge goes on carrying the others.
