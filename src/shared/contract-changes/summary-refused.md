# Summary refused

A `turn_failed` event may carry `summaryRefused` beside `contextOverflow`, when the provider refused to summarize the conversation while its model still answered ordinary requests there.
The home opens a fresh conversation as it does for the context limit, and its notes, feed line and wake say that the conversation could not be summarized instead of naming the limit.
An older home reads the event without `summaryRefused`, as an ordinary context limit, and opens the same fresh conversation with the limit's words.
A home hearing an older computer gets no `summaryRefused`, and the refused summary fails that computer's turn as an ordinary provider failure, as before.
