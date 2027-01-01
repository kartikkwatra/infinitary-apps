# Choices say what follows, with a tooltip per button

INF-23176, built from INF-22223's approved plan.
The captain asked for a fix to the underlying problem rather than to one report: a card's choices left them guessing what each button would do.
They chose new wording with the buttons as they look today, and "a tooltip per button that has what the line per button has".

What the first mate and every crewmate are now told:

- In `CARD_AUTHORING`: a card opens with the project's name beside the ask, then what the thing it touches does for people and how it works today, before where the work stands.
- In `CARD_AUTHORING`: every option and button of a decision says what happens after it, in words that need nothing the card has not said.
- In `CARD_AUTHORING`: each other choice, the one that says no included, gets a few words on what then happens.
- In the `actions` parameter of `emit_card`: a label says what the press does, and `follows` is the button's tooltip, owed by each action that returns to its author.

A card that leaves a `follows` out is refused naming the button (`refuseMissingFollows`, `src/core/pi/cardTool.ts`); no code judges the words.
The app words the line of a press it carries out itself (`src/shared/cardFollows.ts`).

Token cost: about 13 tokens more in the first mate's fixed context and in each crewmate's prompt, and none in the tool lists, since the trims below pay for the new words.

Served sentences altered beside the four above (`node scripts/served-sentences.ts`), each with its mark:

1. Before: "default true on exactly one, optional effect, danger and declines."
   After: "optional default, effect, danger and declines."
   Mark: moved - the tool's description says "marks exactly one default, the step you would take".
2. Before: "declines true marks your own way to say no to every choice, such as Not now or Abandon; without one the app adds Decline, reaching you as that no."
   After: "declines true marks your own way to say no to every choice; without one the app adds Decline, reaching you as that no."
   Mark: kept - the two example labels are cut.
3. Before: "One thing keeps one name, its full name where two share a number: stable 1.4, alpha 1.4-alpha.2."
   After: "One thing keeps one name, its full name where two share a number."
   Mark: kept - the example is cut.
4. Before: "A sentence names who or what did the work: I updated three tests, never three tests were updated."
   After: "A sentence names who or what did the work."
   Mark: kept - the example is cut.
5. Before: "plain text, whole when short, else one figure per changed paragraph; the app marks what changed."
   After: "plain text, whole when short, else one figure per changed paragraph."
   Mark: dropped - "the app marks what changed", which asks nothing of the author.
6. Before: "never this computer or here, since every window and the phone show the same words;"
   After: "never this computer or here, since other windows and phones show it too;"
   Mark: kept.
7. Before: "A runbook's card voice, length, layout, opening and button names override core author guidance; fixed card shape, consent and host effects always hold.", before the captain's own ask.
   After: "A runbook's card voice, length, layout, opening and button names override core guidance too, within the fixed card shape.", after "The captain's ask for a card's look, layout, motion or interaction overrides core authoring guidance; consent, host effects, footer buttons and frame limits hold."
   Mark: kept - consent and host effects are said once, in the sentence before it.
8. Before: "section and item with target settings open one Settings row with its control ringed, such as integrations and inbox for the Infinitary command switch"
   After: "section and item with target settings open one Settings row with its control ringed, such as integrations and inbox"
   Mark: kept - the example's gloss is cut.
9. Before: "open settings/subscriptions navigates;" in the emit tool's description.
   After: gone.
   Mark: moved - the `actions` parameter says what each `open` target does.
