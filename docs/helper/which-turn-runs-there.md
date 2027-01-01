# Which turn runs there

The home reads a computer's roster once at each contact's start, then hears that computer's numbered events.
Which turn runs there is the newer of the two: the roster row, or the last turn's start or end taken since (`turnThere`, `src/core/placed/placedState.ts`).
Every reader asks that one rule:
a conversation opened again (`PlacedOpens.open`),
whether one is open there (`PlacedSessions.conversationOpen`) and an open that must start fresh (`PlacedOpens.askOpen`).

- **A row events have passed.**
  Its turn is followed only until that turn's end is taken.
  Followed longer, an idle task would read Working for a turn whose end never comes again, and a message to it would wait for the twenty-minute check.
- **A turn begun since the row.**
  A conversation opened again in the middle of it follows it while that computer says the conversation works.
- **Work with no turn named.**
  An open can find the conversation working before the turn's start arrives.
  The home reads it as working from then on, and that start, once taken, stands for it, so the turn's end ends both (`PlacedSession.started`).

`src/core/placed/placedTurnThere.bounded.test.ts` holds this for two turns, at every moment the list was read, the conversation was let go and it was opened again.
`src/core/placed/restedConversation.test.ts` holds it for a task that rested while its approval waits for a batch, with both computers and their connection real.
