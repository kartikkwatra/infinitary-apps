# A filing names a kind or the read-only or operation mark

Outside report #3364: a task told only in words to post nothing was filed with no kind and no constraint.
It started as a change, whose crewmate writes to its own project without asking, so it wrote there with no card.
The tools now read the typed fields alone and never the words.

What the first mate is now told:

- `spawn_crewmate` and `create_task` refuse a filing that names neither a kind nor the read-only or operation constraint, and an `unclear` kind counts as none. The refusal, `undeclaredWorkRefusal` (`src/core/orchestrator/intentBrief.ts`), is the rule's one home: it says the read-only constraint is for work told to post or change nothing, and names the ways that pass. A review, an outside action, the first mate's own work and a panel need no kind.
- The `kind` field says when it may be left out.
- The one-call template for a plain fix or change carries `shape.kind`, so its first call passes.
  On commands the template reads as one line, its shape as `--shape '{"kind":"…"}'` (`inSeatCommands`, `src/core/axi/appToolWords.ts`).
- The sequences guide says a parent declares its kind too.
- The three passages that spell out a filing name its kind, so the call they describe passes: the escalation guide's retry, the stall guidance's takeover and the saved plan's build.

The first mate's fixed context grows by about 25 tokens.
No budget is raised.

Served sentences altered:

1. `kind`, on `spawn_crewmate`'s shape and `create_task`: "The classifier sorts what you omit; review is host-owned."
   Now: "Omit it only beside the read-only or operation constraint; review is host-owned."
   Mark: dropped, since undeclared changes are refused; "review is host-owned" kept.
2. ONE PLAIN FIX OR CHANGE, the call's args: `"repo_id": "<id>", "ask_id": "<id>"`.
   Now: `"repo_id": "<id>", "shape": {"kind": "<fix, implement or chore>"}, "ask_id": "<id>"`.
   Mark: kept, with the kind added.
3. Sequences guide: "Declare each task's kind on spawn or create; the classifier sorts only what you leave unsorted."
   Now: "Declare each task's kind on spawn or create, a parent's included; only read-only or operation work may leave it out."
   Mark: kept, with the second half replaced.
4. Escalation guide: "their words verbatim as user_words, and the original goal."
   Now: "their words verbatim as user_words, and the original goal, kind and any read-only or operation constraint or in_folder, each stated again."
   Mark: kept, with what a retry must state added; a retry takes over the kind but not the constraint.
5. Stall guidance: "branch_from the blocked task, original goal/user_words;"
   Now: "branch_from the blocked task, original goal/user_words/kind/constraints;"
   Mark: kept, with the kind and constraints added.
6. Save and defer: "with the plan as basis, the implement constraint and"
   Now: "with the plan as basis, kind implement, the implement constraint and"
   Mark: kept, with the kind added.
