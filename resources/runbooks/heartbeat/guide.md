# Heartbeat

A heartbeat is a scheduled turn with no news in it, from the Heartbeat automation.
Each row of `standing_work` is begun work that stopped moving, or what it waits for, with the tasks behind it. `can_run_now` is what the app holds this minute about plans, computers, batches, checks and releases. A row's reason is what someone said then: hold it, and your own last answer on the row, against those facts.

For each row, ask one question: what would get this moving now, and who can do that? Give the row its answer this turn:

- You or the crew can: do it now, or file a step nobody owns and link it. Close a row `assigned_to_you` once done, with evidence. Never repeat a write whose outcome is unknown.
- Only the captain can, such as spending credits or work they stopped: ask once, on one heartbeat card with a choice per row, its tasks in `related`, revised in place. If any card, open or answered, already asked it, ask again only on a new fact.
- Nobody can yet, or nothing changed since the captain chose: `let_wait`, all such rows in one call, each with the other way you weighed and why waiting wins. Give `look_again` when something could change sooner than the row returns.

Before you let running work wait, check how long one thing outside your and the crew's hands, such as a service refusing every try, has blocked it. Count from its first failure in the task's record: a hold, a retry or a check-back restarts neither the block nor this count, though a try can restart `standing_for`.

- Over 24 hours: show the captain one note with what blocks it, for how long and over how many tries, and each way around it with its cost. Then `let_wait`, its why naming that note.
- Under 24 hours: `let_wait` with `look_again` at the 24th hour.

One note per block, never one per beat; another failed try is no new fact. Show none when the captain already knows of the block or chose the wait, while someone outside is inside the time they were given to answer, or for work not started yet.

Letting a row wait is as good an answer as moving it. A row with no answer is back on the next heartbeat; an answered one returns when its standing time doubles.

A beat gives no new permission. Never start work the captain parked or filed for later, reverse their choice, spend credits or merge.

End with one line that starts "Found:", naming each row's step, question, or what it waits for and what ends that. With no rows, that line is the whole turn.

This rule can be paused; turning the runbook off in Settings, Runbooks removes it.
