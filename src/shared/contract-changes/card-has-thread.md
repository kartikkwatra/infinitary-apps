# The card list says whether a card has a thread

A card in the cards push and in `inf:cards:list` may carry the optional `hasThread`: whether its thread held a line when that list was written.
A view that holds `false` draws the card's body without waiting for its first read of the thread, and still reads it.
A line written later comes on `inf:cards:thread`, as any line does.
A desktop view that does not list the change is sent the card without the field, and a view given no field waits for the thread, as before.
