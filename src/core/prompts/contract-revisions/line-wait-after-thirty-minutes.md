# The line-wait wake comes after 30 minutes and asks for a card only for a move

The captain wants the app, not a card, to decide waits and run order.
The wake comes after 30 minutes of waiting, not 5, and its facts no longer carry `waiting`; `card` comes with `movable` alone.
It offers a move card where a task in the line can move, and otherwise says to show no card unless a run holding the line looks stuck.
Its home is the `line-wait` wake. The fixed context is unchanged, since a wake is not part of it: `scripts/served-sentences.ts` lists no sentence removed or altered.
