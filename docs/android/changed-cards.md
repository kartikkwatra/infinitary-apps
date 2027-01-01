# Changed cards

Once a connection's first card list is held, the computer sends only the cards that changed (`docs/connection.md`, "Changed cards").
`PhoneFrame` puts the whole list back together where it reads the frame,
away from the main thread,
and hands the session and the panels an ordinary `inf:cards`,
each unchanged card the one already held.
A change it cannot place ends the connection with the phone's place before it, and the catch-up brings the list whole, as on the iPhone (`docs/ios.md`, "Reading and returning").
`PhoneCardValuesTest` reads the changes the computer's own test writes (`PhoneCardChanges.json`), and `PhoneSessionTest` holds the change that cannot be placed.
