Adds an optional `drawn` to a card note (`CardNote`) a view sends: on a card whose own script draws, what the card's frame showed around the pick at that moment, each phrase bounded.
It holds the line or caption, the control the words are on, the named picture or control beside them, the question and heading over them, the name of the preview they sit in and what its controls are set to.
Adds to a note's `where` the same phrases and `drawn: true`, which the home stamps when the card's own script draws and the saved body does not hold the pick where it was made.
A whole part of such a card that the saved body does hold keeps its saved place, with the part's name in that body and the settings the view sent beside it, and no `drawn`.
A place not found on such a card carries `drawn: true` beside `why`, with the part it sits in and the heading above it where the body names them.
The home drops the view's `drawn` once it has read it, so no kept note and no wake carries it.
A home without the change ignores a view's `drawn` and says those characters no longer hold the quoted words, as before.
A view without the change sends none, so the home names only the part and its heading; one that reads a note reads `where` without the new phrases.
