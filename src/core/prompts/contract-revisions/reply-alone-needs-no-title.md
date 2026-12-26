# A first mate's reply alone needs no title

INF-15553's first mate evaluation found it, and the follow-up it filed asked for the fix.
The first mate's `emit_card` required `title`, but a reply alone never read it: it writes one line under a card the host already titled.
On commands that refused the reply alone before it ran ("Missing required field title"): every cut run of the sign-off cases on Pi with a Codex model opened with `infinitary-card-axi emit --id <card> --reply ... --answers-message 1 --signs-off`, and the second call, which added `--title`, met the case's call limit.
On typed tools the first mate wrote a title the host threw away.

What the first mate is now served:

- `title` is optional in the first mate's `emit_card` schema, on typed tools and on commands, where `--title` is no longer marked required in emit's help.
  Every crewmate's schema still requires it.
- The emit call template still shows `--title`, as `shows` now names it, so a card's first call writes it as it did while it was required.
- The first mate's `body` description, the rule's one home, now reads "Leave it and title out to write only reply; the card stays as it is."
- A card with a body and no title is refused before anything is shown: "Card refused: give title beside body. Only a reply alone, with body left out, goes without one. Nothing was shown."
- The refusal of a call with no body that is no reply alone now names both fields: "Card refused: give title and body. Leave them out only to write reply alone, with id naming the card whose thread it writes on. Nothing was shown."

The first mate's fixed context grows by about 2 tokens, the two words added to `body`'s description (characters / 4); the refusals are served only after a call.

Served sentences removed or altered (`node scripts/served-sentences.ts`):

1. tool emit_card · body
   - Before: Leave it out to write only reply; the card stays as it is.
   - After: Leave it and title out to write only reply; the card stays as it is.
   - Mark: kept, with "and title" added: a reply alone still leaves body out and keeps the card as it is.
