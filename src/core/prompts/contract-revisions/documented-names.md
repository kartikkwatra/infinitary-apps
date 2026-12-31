# Each thing keeps the name its maker gives it

INF-21687's approved plan, part `served-words`: a merge card called GitHub's repository id a "number".
The word came from a comment in the project's own code; the crewmate that filed the work copied it into the goal and title, and the builder copied it into the commit, the documents and the card.
Neither instruction set said to check a name against its documentation, and the crewmate that filed it never opened the card guide.

What the first mate and every crewmate are now told, in `CARD_AUTHORING` (`src/core/prompts/cardContract.ts`), its one home, before the sentence on pronouns:

- "Call each thing what its maker or documentation calls it, in titles, goals and code too: a repository's id, never its number. Correct a goal, comment or earlier message that does not."

A crewmate is also told, in the description of `file_followup`'s `goal` (`FOLLOWUP_NAMES_RULE`), its one home, which a crewmate served commands reads under followup's call template:

- "The code and its comments may misname a thing: in the title and goal write the name its maker's documentation uses."

The captain chose to add this line after the build's naming test.
Three Claude models filed three facts the code misnames, 66 filings in all.
11 used only the documented name before, 39 with the sentence and the two hints below, and 53 with the line as well.
The first mate's own titles hardly moved, from 1 of 30 to 2 of 30, and it is served no such line.

The first mate's served text grows by 141 characters.
A crewmate's grows by about 400, some 100 tokens.
No budget is raised and no protected sentence changes.

Served sentences altered:

1. "One thing keeps one name, and takes its full name wherever two things share a number: stable 1.4 and alpha 1.4-alpha.2, never 1.4 for both."
   Now: "One thing keeps one name, its full name where two share a number: stable 1.4, alpha 1.4-alpha.2."
   Mark: kept, with its meaning unchanged.
2. `file_followup`, `title`, "Sentence case, ≤64 chars".
   Now: "≤64 chars, each thing by its documented name, not the code's".
   Mark: kept, with the documented name added; "Sentence case" dropped to stay within a placeholder's 64 characters.
3. `file_followup`, `goal`, shown in the template as "<goal>".
   Now: "<What done looks like, by documented names, not the code's>".
   Mark: kept; the field's description is unchanged.
4. `file_followup`, `why`, "What you found, in plain words: the evidence ...".
   Now without ", in plain words".
   Mark: dropped; the rules that swapped technical words for plain ones left with INF-7791, which missed this one.
5. `report`, `waiting_on_captain` reason, "What the captain still has to read or decide, in a few plain words."
   Now: "What the captain still has to read or decide, in a few words."
   Mark: "plain" dropped, for the same reason.
6. `report`, `text`, "The report: outcome first, then what you verified; plain prose".
   Now without "; plain prose".
   Mark: a repeat, still said by the prompt's sentence on reports.
7. `show_merge_card`, `id`, "The merge card's stable kebab-case id, such as merge-footer-fix."
   Now without the example.
   Mark: the example is dropped; the short story's command still shows an id.
8. `revise_required_action`'s template placeholders `<action_id>`, `<expected_generation>` and `<operation_id>`.
   Now: `<id>`, `<n>` and `<id>`.
   Mark: a repeat of each flag's own name.
9. The short story, "One sentence: the need this meets."
   Now: "The need this meets, in one or two sentences, for a reader who forgot the work."
   Mark: kept, with the reader added, since short stories lowered a merge card's context.
10. The short story, "What people using the project gain, 1-5 lines".
    Now: "What people using the project gain, and how it was before, 1-5 lines".
    Mark: kept, with how it was before added.
11. `file_followup`, "Never file progress, captain questions (emit a card), or work you will do yourself."
    Now: "Never file progress or captain questions (emit a card)."
    Mark: a repeat, still said by its opening, "instead of doing it", and by "Not for work your own change needs to be finished"; Antigravity's tool list had no room for both.
