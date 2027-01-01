# A choice on a permission card returns to the crewmate that asked

From outside request #3264: a person said yes to a call the app had stopped, on a review or answer task's card, and the yes closed the task or went to the reviewed work's builder instead of the crewmate that asked.
The app only read the card's own `continues` mark, and the words that ask for the consent card (`allows.gate`) never say to set it.

The app now reads the permission itself: a choice, a no included, on a card with `allows` or `validation_request` goes back to the crewmate that asked and closes nothing.
A card marked `answering`, or one that offers a plan's parts, still answers its task, whatever yes it carries.

Home: the brief of a task that only answers (`ANSWER_CONTINUES_CARD`, `src/core/orchestrator/intentBrief.ts`).
The first mate's words and tools are unchanged, since a choice that closes nothing reaches only the crewmate.

## Served sentence ledger

- Altered: "A card whose choice you go on from rather than your answer, such as a consent before you use something sensitive, declares continues on each revision: that choice comes back to you, and the captain's choice on any other card of yours closes this task as answered, once no other card on it still asks them."
  Now two sentences: after "comes back to you" it adds ", as does any choice on a card with allows or validation_request unless you mark that card answering or it offers a plan's parts", and the rest stands as its own sentence.
  Kept.

This adds nothing to the first mate's fixed context and about 25 tokens to an answer task's brief.
