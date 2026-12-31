# A call on another device

A call holds the microphone of the device it is on, so every window and phone that controls the first mate says a call is on, names that device, and can end it there.

## Who knows

`Calls` (`src/core/call/calls.ts`) at the first mate's computer holds the one call and the name of the device it is on:
the name Settings lists for a paired device or a browser, or that computer's own.
`inf:call:now` reads it, and its push tells every window, browser and phone, whole, as a call starts connecting and as it ends.
The push also names the last call that ended and why.
Phones read it from a home whose welcome lists `call-on-another-device`; an older home answers nothing and the window shows only its own call, as before.
A device reads it again each time its connection comes back, and a read that a newer push overtook is dropped (`followNewest`, `src/renderer/src/plugins/reads/followNewest.ts`).

## What a device shows

A call is on another device when the home's call is not the one last held here and no call is on here (`src/renderer/src/call/callElsewhere.ts`).
The message box then grows the call's row with End call and "Studio is on a call", its Call button goes, and the top bar's chip says the same while Settings or a maximized card covers the message box.
"Another device is on a call" stands where the device has no name.
The iPhone, iPad and Android apps draw the same row in their message box and the same chip where another screen covers it.
The row draws no time, voice level or Mute: those are the microphone's, on the device that holds it.
The chip over other apps shows only a call this computer holds (`docs/live-voice/chip-over-other-apps.md`).
Pressing Call as another device's call starts is refused with "Studio is already on a call."; that line goes when the call does.

## Ending it

End call, `call.toggle` (⌥⌘C) and the first mate's `app_change` action `call-end` (`src/shared/callActions.ts`) all send `inf:call:end` with the call's id, which the home takes from any device.
The row stays until the home says the call is over, so an end that never arrived never looks like one that did.
End is off, with the reason, while the first mate's computer is out of reach.
The first mate's end waits behind no other change and leaves an Activity line naming the device.

The device holding the call closes its microphone at the first word of that end that reaches it:
the call's own `ended`,
`inf:call:now` naming the call as the last one ended,
or its connection to the home closing (`CallsOverLink`,
`src/main/callsHere.ts`).
A word of the call that arrives after its end opens nothing again.
Another call being on never ends one here; only the call's own id does.
The iPhone, iPad and Android apps keep the same rule in their call controllers.

Nothing ends a call because nobody speaks.

## Checks

- `src/core/call/callNow.bounded.test.ts` runs every order of up to six of eleven events from two devices - each pressing Call,
  the voice answering,
  refusing or closing,
  an end,
  a late end of the call before,
  each device going,
  each one's speech - on the real `Calls`,
  and checks that what every device was last told is true and that an accepted end closes the voice's session once and no later speech reaches it.
- `src/main/callsHere.test.ts`,
  "a call ended on another device",
  runs every interleaving of the call's own words with `inf:call:now`,
  with the call's own end lost and with the connection closing,
  and checks that the window hears one end and nothing of the call after it.
- `src/core/core.connection.test.ts` ends a call in the home's own window from a paired device, and a paired device's call from the first mate.
- `tests/browser/call-on-another-device.test.tsx`,
  `tests/browser/card-overlay-call-elsewhere.test.tsx` and `tests/browser/call-busy-elsewhere.test.tsx` draw it.
- `PhoneCallTests.swift` and `PhoneCallTest.kt` keep the phones' rule, and `CallScreensTest.kt` draws the Android row and chip.
