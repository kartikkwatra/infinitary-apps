# A task that moved before it ran

A start that failed, or that a quit cut, leaves its working copy at the task's place.
When the task then moves to another repository or project,
its next start saves and removes that copy as a closed task's goes,
and makes a new one in the right repository (`WorkspaceService.createTaskWorktree`,
`retireCopyElsewhere`).
This holds on the home and on every computer that runs work.

- Only a copy whose own repository marks its branch as this task's goes.
  Any other folder at the task's place is never saved, removed or emptied for the move, a branch named like the task's included.
- What the copy held stays on the task's kept ref in the first repository.
  Files git ignores are not saved, as for any copy that goes.
- A copy that cannot be saved or removed stays whole, and the start is refused with the reason.

A computer that runs work reads which project a copy is of from the address it noted for the task, else from where the copy's repository was cloned (`WorkingCopies.prepare`).
A started task whose project has a new address keeps its copy and its work: the prepare order's id says it follows the project (`followsProjectAddress`, `src/shared/workCopyOrders.ts`).
