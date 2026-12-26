# A computer's own work hours

A computer's own work hours (`docs/devices.md`, "Work hours") reach every start the app places, whatever the decision model and with the computer use off.

## A start

Before the computer question, a computer outside its hours is refused for that reason (`outside-hours`) and never offered.
An answer is kept only while the same computers are closed.
A task that hours alone keep off every computer waits for the first to open (`placementHoursWait`).
Start now still starts it at once, and no computer's hours move or pause it there (its hours watch's `startNow`).
Where the app moves it for a wait in line, that computer's hours hold for it again.

## Work already there when the hours end

The hours decide the same steps as a direction's hours that end (`docs/helper.md`,
"When the hours in a direction end"),
with no question and whichever decision model answers,
`readsHours` or not (`HoursEnd.byHours`).
Each sweep looks at every task the app placed on a computer outside its hours, watched or not.
It leaves out one the captain named, kept or moved there, or started with Start now (`hours_watch.startNow`).
The task moves at a safe pause to the first other computer inside its hours whose rehearsal takes it, or pauses where it is and comes back once its computer's hours open again.
A task its computer's hours keep off is never asked about.

Activity says which step was taken (`ComputerMove.hours.workHours`, `hours_watch.paused.workHours`):

- "Moves from Mac mini to MacBook Pro at its turn's end: the hours Mac mini takes work the app sends it have ended."
- "Paused on Mac mini until a computer's hours for work the app sends it open.
  Messages to it wait."
- "Continues on Mac mini: its hours for work the app sends it are open again."
