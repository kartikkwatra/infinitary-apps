# An answer to a permission

A task's `card_resolved` event,
and the `steered` event of a reply under a card,
may carry `permission: true`.
It says the card asked a permission of its own crewmate's when the answer or the reply was given (`asksPermission`, `docs/delivery-rigor.md`,
"Whose choice a permission card's is").
The mark is saved with the answer because a later revision of the card can end the ask,
and the task's own record then no longer shows it.

A review history leaves out another task's marked events and keeps the builder's own.
The mark lives in the event's existing JSON,
so no migration adds it,
and an event saved before it carries none and is listed as it was.
An older build ignores the property and lists the answer,
as it always did;
nothing is rewritten or deleted,
and the format revision stays at 1.
