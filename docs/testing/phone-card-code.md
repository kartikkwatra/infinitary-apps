# What the phone's card bundles may carry

The phone apps' card and panel hosts (`CardHost.generated.js`, `PanelHost.generated.js`) carry card code only: what a card or panel page runs.
`scripts/phone-card-modules.ts` holds the one list of it, folders and single files of `src/shared`.

`scripts/generate-phone-cards.ts`, which `pnpm check` and `pnpm check:quick` run, refuses a host that would carry a repository file outside the list, and names the import chain that brings it in.
Move what the page needs into a module of its own, or add the file to the list when a page runs it.

A module holding schemas comes in whole with everything it imports, since the bundler cannot prove that an unused `z.object(...)` has no effect.
So a function a page needs lives apart from the schemas around it, as `src/shared/boardDelta.ts` does from `src/shared/tasks.ts`; importing only a type brings in nothing.

The generator records the repository files each host is built from in `scripts/phone-card-modules.generated.json`.
The phone chooser reads a host's changed code by that record and the same list (`hostCodeReach`, INF-16773):
a change that edits card code the host carries,
or none of the host's modules, such as a dependency's,
keeps every owner of the host.
