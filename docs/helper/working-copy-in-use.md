# A working copy in use on a computer that runs work

A working copy there that a program is using stays whole, whether its task closed or no record here explains it (`docs/task-record.md`, "After the close answers", says why).
The computer says so in its answer to a home that asks with `tellInUse` (`src/shared/contract-changes/working-copy-in-use.md`).
The feed names the copy once each time this Mac starts: "Mac mini keeps 1 working copy that is in use, so nothing in it was deleted: inf/blue-footer-a1b2.
The app tries again the next time Mac mini reconnects."

The copy's work is saved here by then, and the program may write more.
So for a copy no record here explains, the next try takes a newer save over the one on the task's kept ref when the newer one builds on it (`PlacedCopies.buildsOn`).
A copy a moved task left there (`docs/helper.md`,
"Moving a task off a computer that is out of reach") is saved again before each try,
onto its own ref,
and the task's record names the newest save (`AwayCopies.save`).

## The copy a started task's move leaves

A copy that a landed move left, or that an unfinished one made, goes on the move's next tick once it is free (`docs/helper.md`, "Moving a started task").
While it stays, the program may write to it, so each later try first saves what it holds onto the move's own ref in the project here (`WorkspaceService.removeMovedCopy`, `PlacedMoves.retireMoved`).
The task's timeline names that ref once the copy is gone.
A copy the first try removes leaves no such ref, or every ordinary move would leave one.
That try waits until the conversation has opened where the task moved, so an edit made in the old copy after its work was packed goes with it.
