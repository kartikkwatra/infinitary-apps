# A closed task's copy that stays is told by a wake

A close used to answer only once the task's working copy was saved and removed, so on a busy computer one close held the first mate's whole turn for minutes.
A close now answers once its record is closed, and the copy goes behind that answer.
A save or a removal that fails can no longer be in the answer, so a wake carries it.

What the first mate is now told:

- A new wake, `closed-copy-stays`, says which closed task's copy stays, where it is, and why.
  When the work could not be saved, it says nothing was deleted, that the app tries again, and that discarding the task again removes the copy with that work in it, so the first mate asks the captain before doing that.
  When only the removal failed, it says nothing is lost and that discarding again tries sooner.
- `settle_task` discard of a closed task whose copy is still being saved and removed is refused in words that say so.

Homes: both rules are the wake's own; no prompt, tool description or parameter changes, so the fixed context does not grow.
