# An ended card's unsent draft

`card_drafts` keeps the rows of a card that ended and is still up,
so a resolved card has rows while its `cards.ended_json` is set (`docs/card-authoring.md`,
"Unsent picks follow you").
The step `ended-card-drafts` adds the trigger `card_drafts_ended_closed`,
which deletes them in the write that clears `ended_json`:
the captain's Close,
and a card opened anew under the same id.
`CardDrafts` stays the only writer of the rows.

`cards.ended_json` takes one addition with no migration:
`quiet` is `true` on a card kept only for what the captain entered and has not sent,
until they reply under it.

A put-off (`cards.put_off_json`) takes one addition with no migration, `stood`:
which of its kept picks were the app's own and the draft's last revision,
read when its task closes and the card stays ended for what the captain never sent.
A put-off kept before this change has none,
so every pick it holds counts as the captain's.
Its ended card still up has no rows,
so the next start puts the put-off's draft back on it (`EndedCards.restore`).

`card_drafts` takes three kinds of row with no migration, for picks a repeated question starts with (`docs/card-authoring.md`,
"A question asked again").
`brought:<name>` on the new card holds the option values the question had when its pick came over,
and goes with the captain's first change to that question.
`moved:<name>` on the ended card holds the answer given away,
so that answer is not counted as unsent while it stands.
`carry-decided` on a card opened under an ended card's own id says what it starts with is settled,
and goes as the card first reaches the stage.
A build that does not know them keeps the picks, shows no line about them and counts the ended card's pick as unsent.

A card ended before this change has no rows and no `quiet`,
and reads as it did.
A build without the step refuses the record,
as for any step it does not know.
