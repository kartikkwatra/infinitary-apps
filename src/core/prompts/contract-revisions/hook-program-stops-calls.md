# A hook whose program changed stops its calls

A hook's native program runs where it is installed, only while it is the one the person approved (docs/hooks.md, "Kept copies").
The `hooks` catalog line still said a changed hook runs its approved copy, which is not so once its program changed.

What changed for the first mate:

- The `hooks` catalog line's current value carries `stopsCalls` on a hook whose program changed or is gone, and the line says such a hook runs nothing and stops every call it covers until the captain does what its row in Settings says.

Homes: the catalog line in `src/shared/crewActionsActions.ts`.
The fixed context is unchanged, 0 tokens: the line is served only when the first mate reads this action, and grows by about 40 tokens there (characters / 4).
