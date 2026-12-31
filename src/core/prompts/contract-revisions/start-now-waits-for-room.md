# Start now on a task that waits for room

The plan the captain approved on INF-18542, with their pick for its question on starting anyway: "Start now on the waiting task, or telling your first mate" (INF-18586, outside request #929).
A task on Automatic waits while no computer has room for it.
The captain may start it anyway: Start now on the waiting task, or words the first mate records as an override of the new soft hold `room-wait`.
The first mate's own start, a start it relays and the ready sweep never pass the wait.

- `update_task`'s description is the one home of the rule: start_now does not pass a room wait, and the override does.
- `room-wait` joins the holds both instruction sets list: `update_task` override's `holds` for the first mate, and a report's `recovery_ways` `hold` for a crewmate.
- About 35 tokens more in the first mate's tools, and about 3 in a crewmate's.

## Served sentence ledger

- Before: start_now applies edits first, stops on refusals, and starts queued work on an available model despite allowance waits.
- After: start_now applies edits first, stops on refusals, and starts queued work on an available model despite allowance waits, never a wait for a computer with room; only override holds room-wait, on the captain's words to start it anyway, passes that.
- Mark: kept. The sentence says all it said, and names the one wait start_now leaves standing.
