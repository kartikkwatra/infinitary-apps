# A card's page during a call on a phone

A card that starts to capture, or plays its own sound after a press, leaves a call with the first mate on;
a phone call, or another app that takes the phone's sound, ends the call.

- Android's WebView asks for the whole phone's sound when a page plays or captures, no setting turns that off, and Android tells the call it lost the sound without saying who took it.
- WebView fetches the audio service from the app before it asks,
  so `PhoneApp.getSystemService` tells `PageSound`,
  which knows WebView's code as the only code in the app's process that the app cannot load by name.
- `PhoneCallSound` takes the sound back when a loss comes within two seconds of such a fetch, and the page plays on more quietly.
  Android refuses the sound while the phone rings, and the call ends.
- WebView also fetches the service to give its sound up once another app took it.
  That fetch comes from Android's own word of the loss, and counts for nothing.
- `PhoneCallSoundTest` checks every order of up to three takers,
  and the `cards-capture` part checks WebView's own asks and another taker's on the emulator.
- On the iPhone and iPad a page's capture leaves the call's audio session alone, so `PhoneCallSound.swift` has no such step.
