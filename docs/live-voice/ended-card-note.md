# An ended card's note

A call's voice gets the card in front, with the picks and words its draft holds (`docs/live-voice.md`, "Answering the card in front").
On a card that ended,
the note leaves those out:
what the person left unsent on it is theirs alone (`docs/card-authoring.md`,
"What you left on a card that ended"),
and the note goes to the voice's provider.
`homeVoiceCardHost` (`src/core/call/homeCardActs.ts`) reads a draft only for an open card.
