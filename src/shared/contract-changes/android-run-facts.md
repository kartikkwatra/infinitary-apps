# An Android phone's use events say its Android version and how its last run ended

The phone diagnostics hand-over (`inf:settings:sharing:phone`) takes two new fields in an event's data: `android_api`, the phone's Android version as its API level, a whole number, and `last_run`, one of `fine`, `crash`, `native_crash`, `not_responding`, `other` or `unknown`.
Every use event (`ios_launch`, `ios_opened`, `ios_ftue_joined`, `ios_ftue_first_message`, `ios_message_sent` and `ios_card_answered`) from an `android_phone` or `android_tablet` carries both.
An `iphone` or `ipad` event and `ios_scene_level` carry neither.
A home from before refuses either field as malformed, so the Android phone app sends them only to a home that lists `android-run-facts`, and `android-system` for its device kind.
To a home that lists `android-system` alone it sends the same use events with the device kind and no other field, which that home takes.
The iPhone app sends neither.
