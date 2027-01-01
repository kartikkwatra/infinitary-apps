# Which kept working files elsewhere the outside-data pass has read

`integrations/outside-reads.json` gains `keptRead`,
by the id of each computer that runs work,
each key of the kept working files it lists with the moment up to which their words were due when they were last read (`KeptOutsideThere`;
`docs/task-retention.md`,
"Kept files a task's record does not place").
It holds ids, keys and times, none of the words.
A ledger without it reads as none read, so each listed one is read once.
An older build ignores it and drops it at its next write, so a newer one reads them all once more.
