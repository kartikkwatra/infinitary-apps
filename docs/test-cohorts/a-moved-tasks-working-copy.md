# A moved task's working copy

`src/core/workspace/movedTaskCopy.bounded.test.ts` has a budget of 65 s (its bounded check's fastest Mac run was 12.2 s, on a loaded host).
It makes 48 copies with real git at a moved task's place, one for each case of whose copy it is and what it holds, in four lanes at once at the run's own priority, and starts the task over each.
