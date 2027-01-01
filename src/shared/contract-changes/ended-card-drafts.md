Keeps the unsent draft of a card that ended and is still up (`Card.ended`) until the captain closes it.
`inf:cards:drafts` reads such a card's draft beside the open ones, and `inf:cards:draft` takes a change to it under the opening it ended in, where a home without this change refuses it as `closed`.
Adds the optional `unsentPicks` to a card's draft (`CardDraft`): on an ended card, how many picks the captain has not sent, leaving out the app's own picks, those a reply already sent and those a put-off keeps for the card's return.
A window or a phone shows Send my answers beside Close on an ended card whose draft carries `unsentPicks` and holds a pick, words or notes not sent; Send is a reply (`inf:cards:reply`) with them.
The home sends drafts without `unsentPicks`, in reads, answers and live frames, to a client whose hello does not list this change, since an older window reads a draft strictly; that window shows Close alone, as before.
A window whose home lists no such change gets no `unsentPicks`, shows Close alone and keeps the picks it holds to itself.
An ended card the captain put aside comes in `inf:cards:list` and `inf:cards` with both `ended` and `minimized`, and `inf:cards:minimize` and `inf:cards:show` bring it back; `inf:cards:places` gives its place as `aside` with `ended`, which an older reader takes as any put-aside card's.
`inf:cards:minimize` puts an ended card aside while it holds something not sent, and leaves any other ended card where it is, as an older home leaves every one.
`inf:cards:close`, an ended card's minus from an older window or phone, puts it aside too while it holds something not sent, and closes any other.
