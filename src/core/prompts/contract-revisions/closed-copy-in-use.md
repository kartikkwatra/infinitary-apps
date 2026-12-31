# A closed task's copy that is in use is told as its own case

A closed task's working copy that a program was using lost the files that program did not hold, on Windows, and no wake said so (#3565).
Such a copy now stays whole, and the wake that says a closed task's copy stays says why.

What the first mate is now told:

- `closed-copy-stays` has a third reason, `in-use`: a program is using the copy, nothing was deleted, its work is saved, the app tries again by itself, and discarding the task again once the program has ended removes the copy sooner.

Home: the wake's own words; no prompt, tool description or parameter changes, so the fixed context does not grow.
