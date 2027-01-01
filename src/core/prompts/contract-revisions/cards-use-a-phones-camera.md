# A card on a phone may use the camera and microphone

The second part of INF-17658's approved plan (INF-17697): the iPhone, iPad and Android apps offer an open card the same calls a desktop window does.
Every card author, the first mate and a crewmate, is now told that a card open on a phone may call `getUserMedia` too.
Its one home stays the card contract (`src/core/prompts/cardContract.ts`); `docs/card-authoring.md` holds the longer guide.
One served sentence gains four words, about four tokens in each prompt that carries it; nothing else is reworded.
A window or phone from before this offers none, which the same line's refusal rule already covers.

Removed or altered:

- "In a card open in a desktop window a script may call getUserMedia as a website does; the app asks the captain." is now "In a card open in a desktop window or on a phone a script may call getUserMedia as a website does; the app asks the captain."
