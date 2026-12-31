# A card's sound clip during a call

A card's sound clip asks for the phone's sound as it starts (`CardSound`).
While a call with the first mate is on, it plays without asking,
since the call ends when a clip's request takes the sound from its own (`PhoneCallSound`).
Only a card's web page may take it and leave the call on (`docs/live-voice/a-card-during-a-call.md`).
Once the call is over, the clip asks again at its next start (`CardSoundCallTest`).
