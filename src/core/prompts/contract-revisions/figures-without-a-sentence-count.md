# Card instructions stop asking for one sentence beside each picture

The captain compared their own card rules with the built-in instructions and asked for two built-in ones to go.
One changes served text here, and the other changes a runbook's page.

What the first mate and every crewmate are now told (`CARD_AUTHORING`): the open body holds the answer, figures and questions. How many sentences explain a picture is no longer said, there or in the answer brief (`answerShape`) and the free-form part's rule (`WHAT_CHANGED_PART_RULE`).

The Self-improvement review card's page no longer asks its "Left out and why" fold for what the person declined before.

The first mate's fixed context shrinks by 7 tokens, and the largest crewmate one by 14.

Served sentences altered (`node scripts/served-sentences.ts`; the bridged command help repeats the tool line):

1. (prompt, both) Before: "The open body holds the answer, figures, one sentence beside each, and questions; the rest [...]"
   After: "The open body holds the answer, figures and questions; the rest [...]"
   Mark: dropped "one sentence beside each" - the captain's own direction replaces it.
2. (tool prepare_change · story) Before: "lead with a figure/picture per change and one sentence beside each, rest in <details>"
   After: "lead with a figure/picture per change, rest in <details>"
   Mark: dropped "and one sentence beside each", as in 1.

The answer brief's two figure sentences lose the same words as 1.
