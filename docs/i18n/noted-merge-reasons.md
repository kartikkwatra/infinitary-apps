# Noted lines that say why a merge did not happen

A task's note opens with "Noted:" in Activity (`feedNoted`), and one that says why a merge did not happen reads in the reader's language after it.
A note whose reason is a message of its own has a second message that holds the opening too,
since a fact fills its blanks only one level deep:
`NOTED_MERGE_ENDS` in `src/core/tasks/taskFeed.ts` pairs the two.
A change to the words of either message, or of `feedNoted`, changes the other in the same way in every language.
