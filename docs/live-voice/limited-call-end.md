# A call that meets the account's limit

A call whose live voice model's account reached its credit or quota limit ends as `limited` (`CallEnd`, `src/shared/liveVoice.ts`), whenever the limit came:
a provider's 402 or 429 as the call opens,
the error OpenAI sends in its place on a connection it first accepts (`setupRefused`, `src/core/call/voiceSession.ts`),
Google's credit or quota close at the setup or partway through the call (`geminiLimited`, `src/core/call/voiceSession.ts`),
or a quiet call's next session refused for either (`openQuietVoice`'s `limited`, `src/core/call/quietSession.ts`).

The line under the message box says "The live voice model's account hit its limit." with Open settings,
for a limit met before the call came on and during it alike,
since only another model or more credit helps (`CallNotice`,
`src/renderer/src/app/CallNotice.tsx`).
On an iPhone,
iPad or Android phone,
which cannot open the computer's Settings,
the line names the computer and Settings → Intelligence,
as the missing sign-in or key's line does,
and offers Try again.
The call button still starts a call.

The home names the end only to a window or phone whose connection lists `call-end-limited` (`endFor`, `src/core/call/calls.ts`).
An older one,
whose schema refuses a member it does not know,
hears `failed` for a call that never came on and `provider-closed` for one that did,
and says the call could not start or dropped,
as before.
`inf:call:now` names it to every window and phone that reads the call on now, since that read is newer than this end ([a call on another device](a-call-on-another-device.md)).
The call trace's `end` line keeps `limited` as its `why`.
