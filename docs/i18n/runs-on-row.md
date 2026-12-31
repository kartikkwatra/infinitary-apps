# A task record's Runs on row

The row carries facts beside its English label and reason (`labelSaid`, `reasonSaid` on `taskRunsOnSchema`, `TaskPlacement.runsOnFact`):
Automatic,
this computer,
why Automatic chose a computer,
why it has not chosen yet,
a cloud sandbox with its provider and what the task has cost there,
and why it cannot take the task yet.
The English agents read stays as it was.
The window words them as it reads the record (`wordedRunsOn` in `src/shared/i18n/wordedActivity.ts`).
The iPhone, iPad and Android word them as they decode the record (`PhoneTask.RunsOn`),
and name the first mate's computer by its name where the row says this computer,
since the reader holds a phone.
A window that controls the first mate names its computer first (`namedRunsOn` in `src/main/view/namedHere.ts`),
and keeps a fact only while it words the line without saying this computer.
A home from before sends no facts, and the row reads as sent.
