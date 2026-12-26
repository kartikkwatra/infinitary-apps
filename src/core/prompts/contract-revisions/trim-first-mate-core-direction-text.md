# Trim the first mate core back under its budget after the start-direction text

The first mate core read 99 tokens over its budget (21,919 against 21,820) after merging could be set at a task's start from a heard direction. The crewmate prompt and both budgets are unchanged. Nine tool texts shortened; no rule moved to a guide, and the core now reads at or under budget by the budget check's count (characters / 4). This is a narrow trim, not a return to the 90% target.

Served sentences removed or altered (`node scripts/served-sentences.ts`):

1. tool spawn_crewmate · direction
   - Before: The standing direction behind autonomy_ask, if any. While the merge decision use is on, autonomy_ask true takes one only as update_task's direction says, with direction_item; else autonomy_ask is only for the captain's own words for this task.
   - After: The standing direction behind autonomy_ask; while the merge decision use is on, only as update_task's direction says, with direction_item.
   - Mark: dropped "else autonomy_ask is only for the captain's own words for this task", which autonomy_ask's own text already says ("Only when the user said in words ...").
2. tool update_task · direction
   - Before: ... taken only before the task starts, and only from a direction heard from the captain that lets a kind of work merge on its own, when this task is that kind from the start, such as a fix for a broken main or a held batch, or a file split. Leave a kind only the finished change can show, such as tests only, to the merge offer.
   - After: ... taken only before the task starts, from a direction heard from the captain that lets this task's kind merge on its own, such as a held batch's fix. A kind only the finished change shows, such as tests only, is the merge offer's.
   - Mark: kept in fewer words; the examples "a fix for a broken main" and "a file split" dropped, since the direction's own numbered item names the kind.
3. tool update_task · direction_item
   - Before: With direction: the number of its item naming this task's kind, such as 1.
   - After: The number of direction's item naming this task's kind.
   - Mark: kept; "such as 1" dropped.
4. tool spawn_crewmate · shape.ongoing
   - Before: ... routine personal-workspace turns commit without waking the first mate.
   - After: ... its routine turns commit without waking you.
   - Mark: kept; "personal-workspace" dropped, since ongoing work is that kind of work.
5. tool open_work
   - Before: For long reads pass the named next for remaining parts.
   - Mark: dropped; each long read's answer names its own next.
6. tool app_state
   - Before: No changes.
   - Mark: dropped; the tool reads only, as its name and "reads" say.
7. tool install_plugin
   - Before: Runbooks carry guidance, HTML parts and pictures, not scripts.
   - Mark: dropped; the consent card and "The host fetches, pins and checks it" still say what the host does.
8. tool tasks
   - Before: Identical card bodies appear once. card alone reads one card.
   - Mark: dropped; both describe a read's own layout, which the answer shows.
