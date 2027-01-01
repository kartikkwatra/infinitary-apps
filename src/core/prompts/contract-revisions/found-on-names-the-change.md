# A task filed for what a change left open names that change

INF-21966's approved plan, part `filed-list`, on the captain's "the short story thing should only be helping combine multiple steps into one, not affecting what the card shows compared to before".
A crewmate that files its own follow-up is linked to the work it was found on, so the merge card lists it under "Filed while working on this".
A short story instead leaves its open items to the first mate, whose filings carried no link, so the card listed none of them.

What changed for the first mate:

- `create_task`, `spawn_crewmate` and `update_task` take `found_on`, the task whose change left something open. The change's merge card then lists the task and never waits on it. On `update_task` it names a change for a task that already exists, which keeps its own origin.
- A key that names no task is refused before anything is filed, and so is a `found_on` on a review.
- The ask in the report a short story records names the change's key and the parameter, and says that a remark with nothing to do files nothing.

Homes: what the parameter means is said once, on `create_task`'s `found_on`; the other two point to it.
When to use it is said once, in the report's ask, which arrives only when a change leaves something open.
The three parameters add about 70 tokens of fixed context (characters / 4).

Served sentences altered:

1. The ask in the report a short story records.
   - Before: File what this change leaves open, or name the task that has it: …
   - After: File what this change leaves open with found_on KEY, or pass found_on KEY on the task that already has it; a remark with nothing to do files nothing: …
   - Mark: kept, with the parameter that records what was only said before, and what a remark needs.
