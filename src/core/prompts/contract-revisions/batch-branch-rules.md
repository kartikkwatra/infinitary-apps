# A new batch branch name waits for the checks

INF-23525, from the captain's ask what helps when "all their CI workflows may still be tied to the old one", and their choice to add the new name to the rules first.

What the first mate is now told, in the project-settings action line:

- `batchBranchRules` goes with `batchBranch` where the project's check files name the one in use: `add-first` or, only on the captain's word, `use-now`. Without it the change is refused, and the refusal names the files; passed without `batchBranch` it is refused too.
- The name in use, saved again, ends a wait.
- A project's settings value adds `batchBranchWaiting` while a name waits: the name, where it stands, the files that lack it, each on the default branch named with it, and the task.

Home: the project-settings action line.
The fixed part grows by about 60 tokens.

Altered: "and a check that starts only on the old name needs the new one added" is replaced by the words above.
