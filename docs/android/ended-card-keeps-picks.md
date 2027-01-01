# What an ended card keeps

A card its author ended keeps the picks, words and notes the person had not sent until they send them or press Close (`docs/card-authoring.md`, "What you left on a card that ended").
Its foot counts the picks not sent (`card-unsent-picks`), Close steps back and Send my answers leads (`card-send-answers`), as the iPhone's does (`docs/ios.md`, "Unsent picks on the phone").
A press sends one reply with all of them, and the card stays with Close alone.
Its minus puts it aside with them, on the face and on the back, and says so; with nothing unsent the minus closes the card, as Close does (`PhoneCardDrafts.minusPutsAside`).
A throw closes no such card (`PhoneSwipeCardState.unsentAnswers`).
From a computer that does not list the `ended-card-drafts` change the phone hears no count and shows Close alone.
`PhoneCardDrafts.sendsAnswers` holds the rule, and `CardsDraftsJourney` checks it against the home's real core.
