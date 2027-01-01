# Runs in on each computer

A project's Runs in stands under Runs on and says whether its commands run in a working copy,
a local container or a virtual machine on the computer that runs the task (`docs/worker-environments.md`,
"In the app").
The home asks that computer for the runtime as a required program when it compares computers, and sends Runs in with the order for the working copy and with the open of the conversation.
That computer checks its own runtime before it makes anything, and answers `preparation-failed` with what it found, which the home words with the computer's name.
A cloud sandbox is a choice of Runs on, never of Runs in.
A project saved with `cloud` in `repos.runs_in` reads as Runs on Cloud sandbox with a working copy in Runs in (`docs/saved-data/project-runs-in.md`).
A task whose Runs on names one is sent to no other computer, since only the first mate's keeps the providers' keys.
A computer whose Infinitary does not list the change is not sent such a task,
by `runsInChange` in `src/core/placed/placedSpecs.ts`:
`project-runs-in` for a container,
`tart-guests` for a virtual machine.
It waits until that computer is updated.

A computer its home removed (`docs/helper.md`, "Removed") destroys its tasks' containers too,
and the removal stays unfinished while their container app does not answer (`docs/worker-environments.md`, "Its life").
