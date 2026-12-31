# Whose levels they are

The `model-slots` settings row carries `own: true` once the person changed a model's level themselves, which is what makes work wait instead of falling back (`docs/routing.md`, "The fallback").
`ModelSlots` is its only writer: `setSlotMembership` sets it on a real change, and a reset of every provider removes it.

A migration (`own-levels`) marks a record from before the app kept this only where the starting levels could not have written it:
a model at a level no starting list ever gave it,
or a provider whose starting models are all in no level.
It reads its own frozen table of starting levels beside the saved `served-starters` row, and leaves out models whose levels an earlier step wrote.
Every other record stays unmarked, keeping the fallback, until the person next changes a level.
Removing `own` from the row reverses the step.

An older build refuses the profile while its migration history names a step it does not know (`docs/saved-data-compatibility.md`, "Before services start").
