# A spent spending budget is named as the captain's own

An account held by the captain's own spending budget was served as one whose plan had used up its allowance, so the first mate told the captain their provider had run out.
These texts now name the budget.

## What the first mate now reads

- The one line about an account whose crewmates are paused opens with "The captain's spending budget on OpenRouter, $4 a day, is spent", with the way back "until the captain raises or removes that budget, or it resets".
  Its home is `cutOffCause` and `cutOffWayBack` in `src/core/orchestrator/outageWakes.ts`.
- A message to a crewmate on such an account answers that the budget is spent, that the message is kept, and that it goes out once the captain raises or removes the budget or it resets.
  Its home is `heldSteerText` in `src/core/pi/crewTools.ts`.
- A carry-on move with no room says the task stays "and the captain's spending budget of $10 a week on its account resets at" its time (`carryOnRefused` in `src/core/orchestrator/taskMoves.ts`), and a refused restart says the task "is held by a spent spending budget" (`src/core/orchestrator/crewRenewals.ts`).
- A start that waits on another computer's account says it "waits for Mac mini's Team gateway budget of $10 a week" (`placedCutOffStartRefusal` in `src/core/orchestrator/taskPlacement.ts`).
- After the captain moves the first mate off such an account, its notice says the old one "had spent the captain's spending budget on it" (`SEAT_LEFT_WORDS` in `src/core/orchestrator/noticeWakes.ts`).

## What a crewmate now reads

- The turn that carries on work an account stopped opens with: "Your last turn stopped at a safe point because its account was paused or had used up its allowance or the captain's spending budget on it, and it can go on now."
  Its home is `TURN_WORDS` in `src/core/orchestrator/turnWakes.ts`.

The words for a provider's own allowance are unchanged.
