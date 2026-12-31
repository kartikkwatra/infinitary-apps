# An approval the project's own rule waits for

Two optional fields on a task's delivery record how a merge waits in a project whose merges need a review (`docs/forge.md`, "A project whose merges need a review"):

- `pullReview.projectRule`: the kept review is the project's own wait for an approval, read from the approvals its host lists, not one the host enforces.
- `mergeAuthorization.withoutApproval`: the click that gave this approval said to merge without one.

A record without them reads as before: a review the host holds, and a merge that waits for an approval where the project asks for one.
An older build ignores both and holds only what the host holds.
Nothing is migrated, so there is nothing to undo.
