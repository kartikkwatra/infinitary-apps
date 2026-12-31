# How the last run ended, on Android

Where Diagnostics is on, the app's use events say which build runs on which Android version and how its last run ended, on the next start after a crash (`docs/sharing.md`, "A phone's events").
It is the soonest word of a build that crashes: Google Play's own crash figures come a night later.
`PhoneRunRecord` reads Android's record first thing as the process starts, so a crash later in the start still counts against its build.
Each run tells Android its build as it starts, and the next start reads it back beside the reason the run ended.
