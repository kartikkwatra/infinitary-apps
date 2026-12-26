# A card about a change no longer opens with whether people will notice it

The captain chose "Remove the line" on the card comparing their general directions with the built-in instructions: their own rule leaves out whether they will notice a change, and the built-in sentence said the opposite.

What the first mate and every crewmate are now told (`CARD_AUTHORING`): nothing in its place. The sentence after it, on cards recommending for or against a change, is unchanged.

Home: the change-effect part of `CARD_AUTHORING`. The fixed context shrinks by about 40 tokens.

Served sentences altered (`node scripts/served-sentences.ts`), for the crewmate and the first mate alike:

1. Before: "A card about a change says near its start whether people will notice it, naming any loss beside any gain, or that it changes only how the project is built, checked or documented."
   After: removed.
   Mark: dropped - the captain's own direction replaces it.
