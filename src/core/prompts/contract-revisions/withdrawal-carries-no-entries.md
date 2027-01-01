# A withdrawal says what it does not carry

INF-19801's approved plan (part keep-ended-draft), from an outside report: a person lost the unsent picks on eight cards when their author withdrew them, some to ask the same question again on a new card.
The app now keeps what was entered on an ended card until the captain sends it or closes the card (`docs/card-authoring.md`, "What you left on a card that ended"), and every author is told how to ask again without ending the card.

What every author is now told:

- `close_card`: to ask again, revise it under its id; only a revision keeps what was entered, so a withdrawal carries none of it to a new card.

The line is the same for every card and author.
Nothing an agent reads says whether anything was entered: `close_card` answers the same either way.

Considered and declined by the captain in the plan: a warning to the author before a withdrawal.

Home: `close_card`'s description, for the first mate and every crewmate.
The first mate's fixed context grows by about twenty tokens.
No served sentence is removed or altered.
