# A captain's hook that stops every call

A hook the captain turned on while no copy was kept of the script it names now stops every call it covers (docs/hooks.md, "A script named with no folder").
The first mate read it as `not-run` or `changed`, which said it never runs or runs its approved copy.

What changed for the first mate:

- The `hooks` catalog line names a state `stops-every-call` for such a hook and says why it stops calls, and that `removed` runs the approved copy.
- A hook whose command cannot be turned on reads `not-run` only while it has no approved copy: one that still runs its copy reads `changed`.

Homes: the catalog line in `src/shared/crewActionsActions.ts`.
The fixed context is unchanged, 0 tokens: the line is served only when the first mate reads this action, and grows by about 50 tokens there (characters / 4).
