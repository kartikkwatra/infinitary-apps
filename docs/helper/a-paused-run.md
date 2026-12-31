# A run the system pauses

A guard outside the run wakes it when the system pauses it,
and ends a run the background started, once, when nothing in it runs (`docs/run.md`, "When the system pauses it").
It keeps three files in the run's data folder:

- `silence-guard.json` holds when the guard last ended the run and what the home has not heard of yet.
- `memory-stops.json` holds each crew program the hard memory limit stopped that the home has not heard of yet (`docs/run.md`, "The hard memory limit").
- `guard.log` holds the guard's own notes.
