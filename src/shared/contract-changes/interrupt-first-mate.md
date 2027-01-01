# Interrupting the first mate from a window

`inf:firstmate:interrupt` ends the first mate's turn it names, and `inf:firstmate:try-again` serves again the message an interrupted turn was on.
A press naming a turn that has ended, or a message that no longer waits, answers `over` or `gone` and changes nothing.
The `inf:firstmate:turn` push and the optional `turn` of `inf:conversation:state` say which turn a view can interrupt, whether its control shows, how many quiet minutes its line says and whether it is stopping; null means nothing runs.
The first mate's quiet card carries the new host operation `interrupt-firstmate`, whose argument names the turn.
A home without the change sends no `turn`, so a view shows no control and its command says the first mate's computer needs an update.
A view without it ignores the push and the field, and gets the quiet card's button without its effect, so the card still reads and the click still interrupts.
