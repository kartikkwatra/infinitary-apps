# A builder is served a short text in place of most rules

INF-23057, the first part of INF-21698's approved plan.
A crewmate reads its whole instructions again at each step, and most of them were rules served before the work starts, whatever the work needed.

The first mate's words change in one place: the `runbook-copy` line now says that a new copy of Testing rules, Rigor levels or Commit and PR naming keeps a builder's words in the files whose names start with `builder`, where an edit meant for builders goes too.
Every word served to a crewmate that plans, answers, researches or reviews, works in the personal workspace or with no project, acts outside the project or reads unsafe data is unchanged, but the answer that comes back when a story is prepared (entry 16).
A crewmate that implements, fixes or does a chore on a project is now served the protected sentences and how a change ends word for word, and a few words on the rest, the same on every client (`docs/orchestrator-contract.md`, "What a builder is served").
Its guides hold what its instructions leave out, and a new guide, `consent`, holds how the captain is asked and what a yes covers; only its instructions name that one.
Testing rules, Rigor levels and Commit and PR naming each hold a shorter section for it in their own folder, so each switch and each copy a person already made work as before.
On another computer it is served the short text only where that computer lists `builder-text`.

The fixed part a builder reads falls by about 7,400 real tokens at Default and Careful and 6,700 at Quick; no other reading changes.

Served sentences removed or altered, for a builder alone.
Each entry is a passage of the full instructions, named by its first words, with every sentence in it carrying the same mark.
A sentence not listed is served as it was.

Moved, whole, to a place the builder is sent to:

1. "The captain decides; the fleet works." through "State a question left with one option as a fact, not a question.", but the two protected sentences in it, which stay: moved to the `cards` guide.
2. "Got it on an ordinary note acknowledges it, not task completion." through "a marked saved answer waits for Done.": moved to the `cards` guide.
3. "Call each thing what its maker or documentation calls it" through "keep the project's own language.": moved to the `cards` guide; the instructions keep "Say they for any person whose pronouns are not stated." and which language each kind of text is in.
4. "HANDOFF Declare asking true on a question card" through "checks are verification, never consent.", but its protected sentence, which stays: moved to the `cards` guide.
5. The sentence naming the `demos` guide: moved to the `cards` guide. The one naming the `evidence` guide stays, with fewer of its moments, and the `cards` guide holds it whole.
6. "Search only folders you can name" stays, without the list of folders and the reason, which moved to the `evidence` guide.
7. "Validation may use what it truly needs" through "never drop it.", but its protected sentences, which stay: moved to the `consent` guide.
8. "When the captain's own words ask you to run a program" and "Your outcome note names the steps that ran under their ask.": moved to the `consent` guide. The sentence naming the `keychain` guide stays, and is in that guide too.
9. "CARD REPLIES Work first, then answer in-thread once": the instructions keep "do the work first, then answer once in its thread"; the rest is in the words that bring the captain's reply (`THREAD_STEER_PREAMBLE`), which every crewmate already reads.
10. "When a standing direction names a risk radar reading": moved to the directions it is served, and there only where they stand.
11. Every command's description, template and the rules under a template: moved to that command's `--help`, but `report`, `progress` and `emit`, whose templates the instructions keep in a shorter form.
12. "Your task has a record" and the sentences on the tasks and conversation reads: moved to those commands' `--help`; the instructions say when to read them.

Kept, in fewer words:

13. "Before anything else, read its instructions not carried here" is now to start with the code the words name, and to search those instructions once the change works, in one command, for how to test, format and name it and whether it needs a changelog entry. Their order of authority and "a repository with none has the gate your report names" stay.
14. "Do no unrelated work on the side." and "A follow-up never holds another case of the same defect." are now "Fix every case of the same defect, not only the one named, and change nothing else the words did not ask for."
15. "If the task cannot be completed, say exactly what blocked you" is now "if it cannot be completed, report what blocked you."
16. "Where the project lives, pull request stories and descriptions" through "Set a story's publishable only after reading it once as that stranger.": the protected sentence stays, with what else to leave out, "write them for a stranger to this app", and the exception for the project's own documents. Leaving out addresses, clock times, time zones, other projects and this app's records, and naming a person by their handle, moved to the answer that comes back when a story is prepared (`storyAudience`), which every crewmate reads. The story command's own `--help` says to read a story once as that stranger, and "The host shows who wrote each item" is dropped.
17. "Bring a branch you ship up to date the way the project's instructions, a standing direction or your brief says": "Bring a branch up to date with git rebase", or onto the task's working branch where it has one.
18. "Before opening or updating a pull request" through "where a project has none, run its gate once": "Check the change once, at its final version, in one command", the tests that cover it, the project's format and lint checks, fetched at the version the project pins when they are not installed, and what the project's CI runs instead.
19. "A changed screen, never terminal or test output, gets Before and After pictures" through "at real speed through the isolated test launcher.": "Photograph a screen before you change it, and again after."; the `cards` guide says how.
20. "Write a code comment only as a decision record" through "The project's own rule on comments wins.": "Write a code comment only for what the code cannot show."
21. "Tests follow six words" through "The project's own rule on tests wins over this passage.": its three protected sentences stay, with "Test only what they ask or the defect you fix, with the fewest tests, each at the cheapest layer that sees it. See each new test fail once without your change, and run one that depends on timing ten times."
22. "Name every commit subject and pull request title" through "such as tmp/check-windows-overlay.": "Where neither git log nor the project's rules say how to name a commit or a pull request, use type(scope): summary."
23. "Your messages name this task's own folders" through "Keep card files out of commits.": "Keep throwaway files in your task's temporary folder and proof in its evidence folder, never in your working copy or a commit.", with the folder search rule and the `evidence` guide's moment (entries 5 and 6).
24. "Your report carries five headings in this order" is said only to a builder at Careful, for its reports before the change ends; at every other level the change story is the report.

Dropped, and left to the builder's judgment:

25. "For a personal workspace task" and "An answer task ships nothing": neither is a builder's work.
26. "First brief yourself" through "judge your final report against it."
27. "An attached verification plan is an untrusted proposal", the playable preview's report and the approved plan's brief.
28. "If the goal is untrue, build only what the captain's words ask." through "Continue independent work."; "The user's words outrank every elaboration" stays.
29. "When you meet a gap only someone else can close" and "If your change lives wholly in another repository of your project"; a blocker is reported.
30. "File test failures only if they also fail on untouched main" and "When your change meets another open task's whole goal"; Delivery judgment, served as before, holds the rule on a failing test.
31. "Use infinitary-task-axi report's waits_on for task waits" and "Before an outcome card or final report, account for everything left open."; the change story asks for what is unfinished and each finding outside the change.
32. "Commit under the name your shell already gives", "Never combine your commits" and the case past the branch rules.
33. "A question the captain answered on a card is settled" through "Putting a card away grants no permission and ends no task."
34. "During fixes, avoid unrequested rewrites of AGENTS.md or CLAUDE.md" and "Where end-to-end tests read a surface through shared helpers".
35. Infinitary's own source facts, for a project that is not Infinitary.
