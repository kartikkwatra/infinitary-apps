# Timeline sets

The compaction candidates and the timeline lines holding words from outside each live in a table of their own,
`task_events_compactable` and `task_events_outside_lines`,
with `task_event_sets` naming each set's rule and how far its fill has reached (`src/core/storage/taskEventSets.ts`,
`docs/task-retention.md`).
Opening the current schema makes them,
with the triggers on `task_events` that keep them current,
without a migration version,
and drops the `task_events_compaction` and `task_events_outside` indexes an older build made.
A set made from other words than this build's, or missing a trigger, is emptied and fills again after the start.
An older build ignores the tables, and its writes still keep them current through the triggers; it makes its two indexes again at its own start.
No saved-data format revision is needed, and dropping the three tables and their triggers reverses it.
