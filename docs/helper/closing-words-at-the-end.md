# Closing words of a turn first known at its end

A home that kept its place in a task's events past the start of a turn on another computer, and then restarted, does not know that turn when it takes the rest of its events.
That turn is first known at its end: `turn_ended` with its order starts it here as a continuation (`PlacedSession.ended`), and that start empties what the turn said so far (`CrewTurns.beginTurn`).
So closing words (`turn_closed`) taken while the session follows no turn wait, and are said once that end starts the turn, where they are the turn's report candidate.
An end that starts no turn, such as a bare interruption, drops them.
`src/core/placed/placedSession.closingWords.test.ts` holds the order, and `src/core/placed/placedClosingWords.test.ts` holds it over the real connection, with the home restarted while the turn ends.
