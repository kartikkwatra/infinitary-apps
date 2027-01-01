# Start now on a task that waits for room, on Android

A queued task that waits for a computer with room offers Start now among its row's moves and as the record bar's primary button (`PhoneRowMoves`, `PhoneRecord.bar`).
It is the move `start-anyway` (`docs/task-board.md`,
"Start now on a task that waits for room").
It asks once in the Mac's words,
which name the computer and what it is short of (`PhoneRecord.startAnywayAsk`).
The record puts its ask away when the computer or the shortage changes.
A shortage this app does not know offers no Start now,
since it could not ask about it (`PhoneTask.RoomStart.read`).
