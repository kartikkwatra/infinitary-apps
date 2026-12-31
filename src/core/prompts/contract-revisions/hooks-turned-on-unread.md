# A captain's hook turned on before its args or shell were read

A hook the captain turned on while Infinitary did not read its `args` or `shell` stops every call it covers (docs/hooks.md, "A hook with args").
The `hooks` catalog line gave one reason for the state `stops-every-call`, that no copy was kept of the script the hook names, which is not why such a hook stops.

What changed for the first mate:

- The line names both reasons for `stops-every-call`: no copy kept of the script, or `args` or a `shell` that Infinitary did not read.
- A hook with `args` lists them beside its command.

Homes: the catalog line in `src/shared/crewActionsActions.ts`.
The fixed context is unchanged, 0 tokens: the line is served only when the first mate reads this action, and grows by about 14 tokens there (characters / 4).
