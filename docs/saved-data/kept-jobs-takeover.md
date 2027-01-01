# Kept jobs and stops in a takeover

A copy kept on a computer whose version lists `standby-kept-jobs` holds `kept/jobs.json` from now on,
as any record file (`RECORD_ROOTS`,
`src/core/homeMove/record.ts`),
and still holds each task's `crewmates/<task>/stops.json`.
A copy kept on an older computer never gets `kept/jobs.json`,
from the home or from another copy,
since that computer would take the old home's jobs for its own on a takeover;
once it lists the change,
its next hello brings the record in.
A takeover that brings in a newer copy holding no `kept/jobs.json`,
from such a computer or one updated after the old home was lost,
lays this computer's own in its place when both copies name the same way back (`TakeOverHere.run`):
the home never deletes the file,
so a copy without it was never sent it.
A takeover rewrites the files it lays out from the copy, never the copy itself (docs/leftover-programs.md,
"A takeover"):

- In `kept/jobs.json`, each job whose `computer` is null names the old home's way back (`devices/returning.json`) instead; the field keeps its shape.
  With no way back those jobs leave the file, and `kept/left-out.json` (`{ version: 1, from, labels }`) names them until the first start says so in Activity and removes it.
- Each task's `stops.json`,
  and a `stops.json.next` a write left,
  goes;
  `crewmates/<task>/stops-left-with.json` (`{ version: 1, homes: [{ computer, name, stops, keeps }] }`,
  `src/core/tasks/stopsLeftWith.ts`) keeps each stop's label and each keep,
  for the old home named by its way back,
  or null with none.
  The task's close removes the file, and so does a close order the old home answers for the task.

An older build ignores both new files: it runs no stop from them and lists no job from `left-out.json`.
A copy kept by an older home holds no `kept/jobs.json`, so a takeover from it starts with no kept jobs, as before.
The format revision stays at 1.
