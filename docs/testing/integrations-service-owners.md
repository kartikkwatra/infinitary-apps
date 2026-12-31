# What the integration service's owners select

`IntegrationsService` (`src/core/integrations/service.ts`) keeps five owners behind its own methods (`docs/integrations.md`, "The record"):
`callReach.ts`, `connectionAdds.ts`, `connectionEdits.ts`, `connectionEvents.ts` and `integrationRoster.ts`.
Only the service imports them, so an edit to one selects the unit tests the service selects, those of the service's own row in `scripts/unit-reach-links.ts` included.
An owner another module imports too, even for a type, no longer inherits them: a type another module needs belongs in `serviceTypes.ts`.

The tests that import the service itself reach what only an owner imports one hop past the two the selection reads, so a row there keeps them selected for every module an owner imports.

Rule 14 of `docs/testing.md`, "Journeys on the pull request", stops one import short of the owners.
A row of `FALLBACKS` in `scripts/affected-journeys.ts` requests every journey the service requests.
`tests/unit-reach-integrations.test.ts` holds them all.
