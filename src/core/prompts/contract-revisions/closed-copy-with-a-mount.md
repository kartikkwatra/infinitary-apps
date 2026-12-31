# A closed task's copy with a disk mounted in it is told apart

A closed task's working copy now stays while a disk or another folder is mounted in it, since deleting the copy could delete the files there.
The `closed-copy-stays` wake knew two reasons a copy stays, and neither says this.

What the first mate is now told:

- The wake says a disk or another folder is mounted in the copy, or that the app could not read what is mounted there.
- It says nothing in the copy was deleted, that discarding the task again is refused for the same reason, and that the app unmounts nothing and tries again.

Homes: the rule is the wake's own; no prompt, tool description or parameter changes, so the fixed context does not grow.
