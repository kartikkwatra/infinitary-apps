Marks the picks a new card was given from an ended card of the same author that asked the same question on the same task.
Adds the optional `broughtOver` to a card's draft (`CardDraft`): on an open card, the names of the questions that still hold such a pick, absent when none does.
The pick itself is an ordinary answer in the draft's `answers`, so a press sends it as any other pick.
A window or a phone says on the card how many picks were brought over and clears them with an ordinary `inf:cards:draft` change that sets each named question back to no pick; a question changed any other way leaves the list too.
The home sends drafts without `broughtOver`, in reads, answers and live frames, to a client whose hello does not list this change, since an older window reads a draft strictly; that window shows the picks with no mark.
A window whose home lists no such change gets no `broughtOver`, and a repeated question starts empty there.
