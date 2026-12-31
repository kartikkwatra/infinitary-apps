# Every change ends with one story, in one written-out command

INF-22148, the first part of INF-21966's approved plan.
A crewmate ended an ordinary change with six short fields and a Careful one, or one needing a section, with the full story, so a short story met a refusal and was written again, and its card lost Before, After and the reason for each low risk.

The first mate's own words are unchanged.
A crewmate's prompt now writes out one command for every task with a change: `merge-card` with `--story` in the one form, its `validationRows` where the task is Careful and its `sections` where a runbook of the task asks for one.
The app reads `base`, `head` and each picture's version where the author leaves them out, and sending the story stands for `publishable`.
`short_story` leaves the served schema, help and templates; a conversation begun before still ends its change with it.
A crewmate on a computer whose app came before this change is served no written-out command: its "ENDING A CHANGE" sends it to that app's own `prepare --help --full`, since that app refuses a story without the fields this one fills in.
A field nested in a call that its object does not list is refused by name, on every client.

Each rule has one home: what ends a change and what each field holds, the prompt's "ENDING A CHANGE"; every other field's rules, `prepare_change`'s story parameter.

The fixed part a crewmate reads grows by about 225 real tokens for an ordinary change and 900 for a Careful one, whose prompt now carries the command; both stay inside the budget.

Served sentences removed or altered (`node scripts/served-sentences.ts`):

1. prompt, a crewmate whose change is not Careful
   - Before: Use infinitary-task-axi followup for discoveries by its rules, except those your short story lists in open.
   - After: Use infinitary-task-axi followup for discoveries by its rules, except those your change story lists in unfinished.
   - Mark: kept, with "short story lists in open" now "change story lists in unfinished".
2. prompt, a crewmate whose change is not Careful
   - Before: If nobody owns it, list it in your short story's open, which hands it to the first mate and says so on the card; with no short story, hand it over with needs_firstmate and say so on the card.
   - After: If nobody owns it, list it in your change story's unfinished, which hands it to the first mate and says so on the card; with no change story, hand it over with needs_firstmate and say so on the card.
   - Mark: kept, with the same new names.
3. prompt, a crewmate whose change is not Careful
   - Before: Report finished work, findings and blockers explicitly with infinitary-task-axi report; a short story the app records is that report; plain prose, sentence case, no exclamation points or emoji.
   - After: Report finished work, findings and blockers explicitly with infinitary-task-axi report; a change story the app records is that report; plain prose, sentence case, no exclamation points or emoji.
   - Mark: kept, with the story's new name.
4. prompt, a crewmate whose change is not Careful
   - Before: ENDING A CHANGE Once your change is committed, and pushed where it goes through a pull request, one short story ends it: it is the merge card, the pull request's description and your report, in place of one under five headings.
   - After: ENDING A CHANGE Once your change is committed, and pushed where it goes through a pull request, one change story ends it: it is the merge card, the pull request's description and your report, in place of one under five headings.
   - Mark: kept, with the story's new name.
5. prompt, a crewmate whose change is not Careful
   - Before: Run it as written, with no help read first:
   - After: Run it as written, with your own words and no help read first:
   - Mark: kept, with "your own words" added.
6. prompt, a crewmate whose change is not Careful
   - Before: infinitary-change-axi merge-card --id merge-change --short-story "$(cat <<'STORY'
   - After: infinitary-change-axi merge-card --id merge-change --story "$(cat <<'STORY'
   - Mark: kept, with the one form's flag.
7. prompt, a crewmate whose change is not Careful
   - Before: "why": "The need this meets, in one or two sentences, for a reader who forgot the work.",
   - After: "why": ["The need this meets, in one or two sentences, for a reader who forgot the work."],
   - Mark: kept, as a list of one, the one form's shape.
8. prompt, a crewmate whose change is not Careful
   - Before: "changed": ["What people using the project gain, and how it was before, 1-5 lines"],
   - After: "whatChanged": ["What people using the project gain, 1-5 lines"],
   - Mark: kept, with "and how it was before" moved to the `before` line: "How it was, in one sentence, with what you measured".
9. prompt, a crewmate whose change is not Careful
   - Before: "risk": {"blast": "low", "behavior": "low", "undo": "low", "evidence": "low", "sensitivity": "low", "novelty": "low", "deps": "low"},
   - After: no served sentence resembles it
   - Mark: kept, one line per dimension, each with its `level` and `why`.
10. prompt, a crewmate whose change is not Careful
   - Before: "open": []}
   - After: "unfinished": []}
   - Mark: kept, under the one form's name.
11. prompt, a crewmate whose change is not Careful
   - Before: Rate each risk yourself: "low", or "medium: why" or "high: why" (100 characters).
   - After: no served sentence resembles it
   - Mark: kept as "Rate each risk yourself, low, medium or high, and say why (100 characters).".
12. prompt, a crewmate whose change is not Careful
   - Before: List in open what is unfinished and each finding outside your change: the first mate files them, so file and report none of those yourself.
   - After: List in unfinished what is unfinished and each finding outside your change: the first mate files them, so file and report none of those yourself.
   - Mark: kept, with the new name.
13. prompt, a crewmate whose change is not Careful
   - Before: Only a changed screen adds views: `infinitary-task-axi guide cards` says how its pictures are taken, and the call's own shape names their fields.
   - After: A changed screen takes views in place of noPicture: `infinitary-task-axi guide cards` says how its pictures are taken, and the call's own shape names their fields.
   - Mark: kept, with "in place of noPicture" added.
14. prompt, a crewmate whose change is not Careful
   - Before: Use infinitary-change-axi prepare's full story instead when it needs required actions, after-merge steps, validation rows, sections, files or its own commit text.
   - After: no served sentence resembles it
   - Mark: moved: "Add squash for a commit subject, body or footers of its own, and requiredActions, afterMerge, files, sections or projectText only when the change needs them", and the `validationRows` and `sections` lines the command carries where the task needs them.
15. command infinitary-change-axi prepare
   - Before: Never write versions, hashes or revisions in text; use base, head and captureHead.
   - After: Never write versions, hashes or revisions in text.
   - Mark: dropped "use base, head and captureHead", which the app now reads.
16. command infinitary-change-axi prepare · --story
   - Before: why one sentence; whatChanged 1-5 one-clause bullets of user gain; before and after one sentence each with measured numbers; checked 1-6 observed {check, result} facts outside recorded scenarios.
   - After: why one or two sentences for a reader who forgot the work; whatChanged 1-5 one-clause bullets of user gain; before and after one sentence each with measured numbers; checked 1-6 observed {check, result} facts outside recorded scenarios.
   - Mark: kept, with "one sentence" now "one or two sentences for a reader who forgot the work".
17. command infinitary-change-axi prepare · --story
   - Before: base, head and captureHead are full 40-char git rev-parse commit ids; later revisions keep the first base and kept Before media.
   - After: Leave out base, head and captureHead: the app reads them, and later revisions keep the first base and kept Before media.
   - Mark: dropped the ask for full ids, which the app now reads; "later revisions keep the first base and kept Before media" stays.
18. command infinitary-change-axi prepare · --story
   - Before: Before media name base, After media head; another version needs applicability and is kept, not displayed.
   - After: no served sentence resembles it
   - Mark: moved: "A picture taken at another version names it in captureHead, a full commit id, with applicability, and is kept, not displayed.".
19. command infinitary-change-axi prepare · --story
   - Before: Public-writing rules apply (write for a stranger); publishable true declares you read it whole once as that stranger and it holds nothing personal or local.
   - After: Public-writing rules apply (write for a stranger); sending it declares you read it whole once as that stranger and it holds nothing personal or local.
   - Mark: kept, with "publishable true declares" now "sending it declares".
20. command infinitary-change-axi merge-card · --short-story
   - Before: The six fields that end an ordinary change, in place of story; the app reads its versions and branch itself.
   - After: no served sentence resembles it
   - Mark: dropped with the retired field; "ENDING A CHANGE" says what ends a change.
21. command infinitary-change-axi merge-card · --short-story
   - Before: Work that needs more takes story.
   - After: no served sentence resembles it
   - Mark: dropped, since one form covers all work.
22. command infinitary-change-axi merge-card · short_story.views[].map
   - Before: Path to a filled map data block (JSON); the merge card draws it live.
   - After (command infinitary-change-axi prepare · story.views[].map): Path to a filled map data block (JSON); the merge card draws it live.
   - Mark: moved to `prepare`'s story, word for word.
23. command infinitary-change-axi merge-card · short_story.views[].map
   - Before: Kind changed, no Before, one After picture.
   - After (command infinitary-change-axi prepare · story.views[].map): Kind changed, no Before, one After picture.
   - Mark: moved to `prepare`'s story, word for word.
24. command infinitary-change-axi merge-card · short_story.views[].after[].faults
   - Before: change: fix and retake; before-change: already there; chosen: the captain's words or approved plan.
   - After (command infinitary-change-axi prepare · story.views[].after[].faults): change: fix and retake; before-change: already there; chosen: the captain's words or approved plan.
   - Mark: moved to `prepare`'s story, word for word.
25. prompt, a Careful crewmate
   - Before: Use infinitary-task-axi followup for discoveries by its rules.
   - After: Use infinitary-task-axi followup for discoveries by its rules, except those your change story lists in unfinished.
   - Mark: kept, with "except those your change story lists in unfinished" added, as ordinary work already read it.
26. prompt, a Careful crewmate
   - Before: If nobody owns it, hand it to the first mate with needs_firstmate before the card goes up and say so on the card.
   - After: If nobody owns it, list it in your change story's unfinished, which hands it to the first mate and says so on the card; with no change story, hand it over with needs_firstmate and say so on the card.
   - Mark: moved to the story's `unfinished`, as ordinary work already read it; with no change story, `needs_firstmate` stays.
27. prompt, a Careful crewmate
   - Before: Report finished work, findings and blockers explicitly with infinitary-task-axi report; plain prose, sentence case, no exclamation points or emoji.
   - After: Report finished work, findings and blockers explicitly with infinitary-task-axi report; a change story the app records is that report; plain prose, sentence case, no exclamation points or emoji.
   - Mark: kept, with "a change story the app records is that report" added.
