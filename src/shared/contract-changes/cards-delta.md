# A connection sends only the cards that changed

A view that lists this change is sent the whole card list (`inf:cards`) as its connection's first card push, and `inf:cards:delta` for a later one: `{"baseSeq":N,"ids":[...],"upserts":[...]}`.
`baseSeq` is the number of the card push before it on the same connection, `ids` is every open card's id in the list's order, and `upserts` holds the cards that are new or changed since that push, whole.
The list is each id's card from `upserts`, or from the list the view held after the push `baseSeq` names; a card no id names is gone.
A view that does not hold that push, or misses a card an id names, drops the connection without counting the push as read, and the catch-up brings the whole list.
The home may send the whole list at any time, and a catch-up always does.
A view that does not list the change is sent the whole list each time, as before.
