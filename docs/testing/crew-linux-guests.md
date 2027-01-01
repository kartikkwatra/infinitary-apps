# A crew Linux guest on a Mac

Repo rule: this applies to this repository’s tests only.

Use the project's Linux CI for proofs it can run.
For a proof that needs a disposable Linux virtual machine on a Mac, the first mate assigns one turn per host across all tasks and working copies.
Ask the first mate for that turn before downloading or cloning a guest; if a task already owns the turn, wait or use Linux CI.
Stopped guests count too.
This cap does not govern provisioned CI runners or anyone's personal machines.
Register an exact stop-and-delete command for the task's guest when it is created,
then delete that guest and confirm it is gone before releasing the turn,
whether the proof passes,
fails or is stopped.
Do not keep a guest while waiting for review or another proof; keep only the allowed evidence and take a new turn if needed.
