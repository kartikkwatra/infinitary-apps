# A paused or used-up account holds its crew work before a refusal

Crew work on an account that was paused, or whose allowance was used up while Keep going on credits was off, kept taking turns until the provider refused one, and a provider that serves on paid credits refuses none.
The app now holds that work itself and stops a running turn at a safe point, so three texts name the new facts.

## What the first mate now reads

- The one line about an account whose crewmates are paused also comes for a paused account: "The captain paused the Claude account in Settings, so the crewmates on it are paused", with the way back "until the captain ends the pause".
  Its home is `cutOffCause` and `cutOffWayBack` in `src/core/orchestrator/outageWakes.ts`.
- A message to a crewmate on a paused account answers that the captain paused the account, that the message is kept, and that it goes out once they end the pause in Settings.
  Its home is `heldSteerText` in `src/core/pi/crewTools.ts`.

For a used-up allowance the existing lines serve unchanged, now from the reading that shows it rather than from the first refusal.

## What a crewmate now reads

- The turn that carries on work stopped this way opens with: "Your last turn stopped at a safe point because its account was paused or had used up its allowance, and it can go on now."
  Its home is `TURN_WORDS` in `src/core/orchestrator/turnWakes.ts`, beside the line for a cost limit.

No earlier sentence changes.
