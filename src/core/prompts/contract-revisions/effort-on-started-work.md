# The reasoning effort of started work

An outside request asked why a picked-up task's model can change but its reasoning effort cannot.
The plan behind this change found that the refusal's stated reason did not hold: every reopen of a conversation already reads the task's own effort.
On that plan's card the captain chose that a bare effort change on a running task applies when the current turn ends, by reopening the same conversation on the same model, and that the record's model menu offers no effort list, so the first mate names it as before.

`update_task reasoning`, and null, now passes on started work as well as open work; finished and dropped work and non-work tasks still refuse, in words that say which tasks take it.
Its description now reads "Captain-named effort for open or started work; null inherits Models. On started work: the task-settings guide."
The task-settings guide gains one line, its one home: a crewmate mid-turn keeps its effort until that turn ends, then the same conversation reopens on the same model at the new one; with `override_model_id` in the same call, one switch at it; naming the effort it runs at ends a change still waiting.
The guide is served on request, so the fixed context grows only by the description's few added words.

Removed or altered served sentences (`node scripts/served-sentences.ts`):

1. tool update_task · reasoning
   - Before: Captain-named starting effort for open work; null inherits Models.
   - After: Captain-named effort for open or started work; null inherits Models.
   - Mark: kept. It still says all it did; "starting" goes because started work takes it too, and "On started work: the task-settings guide." is added beside it.
