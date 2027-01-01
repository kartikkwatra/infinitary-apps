# What the GitHub forge's owners select

`GitHubForge` (`src/core/forge/providers/github/githubForge.ts`) keeps its owners behind its own methods (`docs/forge.md`, "The kinds").
`mergeRules.ts`, `projects.ts` and `teamQueueFiles.ts` are imported by the forge alone, and `merges.ts` and `pulls.ts` by the forge and each other,
so an edit to one selects the unit tests the forge selects.
An owner a module outside these imports too, even for a type, no longer inherits them.

Ten journeys reach the forge by import but not its owners: those that start work through `tests/helpers/placedHome.ts`,
and the GitLab and Bitbucket deliveries through `src/core/forge/index.ts`.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests them.
`tests/unit-reach-github-forge.test.ts` holds both.

`githubForge.owners.test.ts` beside the forge pins what each owner answers, always through the forge's own methods.
