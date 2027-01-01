# A limit spent at the provider is named as one

OpenRouter refuses a request when a limit the captain set there on the key is spent, and the app read some of those refusals as a lost sign-in and the rest as ordinary failures.
The app now names the limit and holds the account, so the line about its paused crewmates names it too.

## What the first mate now reads

- The one line about an account whose crewmates are paused opens, for such a limit, with "The spending limit the captain's key has at OpenRouter is used up".
  Its home is `cutOffCause` in `src/core/orchestrator/outageWakes.ts`.
- Its way back is "until it resets, at the time it names, or the limit is raised at OpenRouter", and only "until the limit is raised at OpenRouter" when the limit never resets.
  Its home is `cutOffWayBack` in the same file.

The line for a plan's used-up allowance does not change.
