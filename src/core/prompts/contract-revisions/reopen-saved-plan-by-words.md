# A saved plan is the same task, reopened by Start or words

Save and defer closed a plan and had the first mate file a second task to build it later.
That build could only be started, so words that asked to reopen the plan, or to change it, met a card asking whether to build (outside request #471, INF-11649).
The captain chose to keep one task instead: a save puts the plan's own task back in the backlog, and starting it reactivates that task.

The host now does the save: the plan card's Save and defer carries `until` word with `backlog` true, and the same task waits in the backlog with its card and picks.
The plans guide, which is read on demand, is the one home of what the first mate does with it:

- file nothing for a save, except when the save closed the plan, as on a card from an older version;
- on words that bring back, revise or talk over a saved plan, or would change it, `start_now` on that plan task, which brings its card back and builds nothing, then steer its crewmate with any words beyond the reopening;
- answer a question that changes nothing from the record;
- on words to build it, `start_plan` on a plan whose card declared parts, which files them and closes it; on a card with no parts, steps alone included, file its work, after `start_plan` when it declared steps, and settle it as answered if it is still open.

The core's list of guides names the moment, about 15 tokens of fixed context.
The planner's half is in its answer-shape section and in two tool descriptions: `emit_card` says what `backlog` does on an `until`, and `reply` says when `puts_off` carries it.
The `ready-start` wake of an older separate build names its plan and asks for `start_plan`, so a set time never starts such a build whole.

## Served sentences altered

1. The prompt's GUIDES list, altered in its `plans` entry.
   - Before: "plans - a choice, Start or build words on a plan or answer card, or authorized work to file or start, before any create_task, update_task or link_tasks it brings"
   - After: "plans - a choice, Start or build words on a plan or answer card, words that bring back, talk over, change or build a saved plan, or authorized work to file or start, before any create_task, update_task or link_tasks it brings"
   - Marked: kept; it says all it did and names one more moment.
2. The plans guide, "Save and defer keeps the agreed plan for later, starts nothing, and authorizes no build: in that turn the first mate reuses the plan's planned successor, or else files one with create_task, on request, titled "Build the saved plan: …", with the plan as basis, kind implement, the implement constraint and the plan's original user words - never a second, and with no card or reminder. Abandon files nothing."
   - After: the app puts the plan's own task back in the backlog, so nothing is filed and no card or reminder is raised; only when the save closed the plan does the first mate reuse or file that build as before.
   - Marked: narrowed to a save that closed its plan, which is the captain's choice above.
3. The plans guide, "A saved plan's start_plan waits until the captain starts its build or asks to build it. On a plan whose card declared parts, that approves the plan as Approve and build would: call start_plan then, …"
   - After: "A saved plan's start_plan waits until the captain approves its card or asks to build it. The captain's Start on a separate saved build of a plan whose card declared parts approves that plan as Approve and build would: call start_plan then, …"
   - Marked: kept for a separate saved build; a Start on the plan itself now approves nothing.
