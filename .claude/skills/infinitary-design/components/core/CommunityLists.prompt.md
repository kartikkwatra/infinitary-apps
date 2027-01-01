Settings → Community: the runbooks and panels people share, what the person added, what they made, and the project's pages, in four tabs.

**The tabs.**
A `TabStrip` heads the section (`TabStrip.prompt.md`): "Find", "Added", "Mine" and "GitHub, Discord and X", with `--space-5` to the panel under it.
It opens on Find, then on the tab last used until the window closes; a landing shows the tab that draws its row.
A tab carries no count and no mark.

**Find, its head.**
An `Input` at its default size, the section's full width, its placeholder and name "Find a runbook or panel".
It searches both lists by every word typed, over an item's name, line and author; Esc empties it.
Once either list holds more than six, `GroupedPills` "All", "Runbooks" and "Panels" stand under it, named "Which kind"; the kind chosen stays while words are typed.
Beside them, wrapping under them when narrow, "Order" at `--text-sm` / `--fg-2` names a small native `select`: "Newest", "Most added" and "Recently updated".
While words are typed "Best match" takes the place of "Newest".
Find always opens on "Newest"; the menu goes when neither kind holds more than one item, and "Most added" when no totals were read.

**The lists.**
Under All, runbooks then panels, each a `SectionLabel` over six rows at most: "Newest runbooks" and "Newest panels", and with words "Runbooks" and "Panels", best match first.
Another order says so in their place: "Most added runbooks", "Recently updated panels".
Each runbook is a row, its own `SettingRow` box, `ROW_GAP` apart; panels are a grid of tiles.
A list with more ends in a ghost `sm` Button that says its total, "Show all 2,140 runbooks", which chooses that kind's pill and moves focus to it.
One kind is one list twenty rows at a time, headed "2,140 runbooks, newest first", "31 runbooks, best match first" or "2,140 runbooks, most added first"; its last button, "Show 20 more", says how many it adds and moves focus to the first new one.
With words, a list with no match goes; when nothing is left, one quiet line says "Nothing shared matches “{words}”.", or "No runbooks match “{words}”." for one kind.

**A row.**
Left to right: one button holding a 12 px Lucide chevron-right at `--fg-3`, the name at `--text-base` / 500 over "by {author}", a gap, "v{version}" in the reading font at `--text-xs`, and the item's line at `--text-sm` / `--fg-2` over what a runbook holds, one quiet line at the same size, "3 skills" and "1 card part", each its own text `--space-4` apart with no mark between them.
At the other end stands "1,200 adds", quiet at `--text-sm`, then a secondary `sm` Button "Add"; the adds go above the button once the two would take half the row.
"Mine", "Added" or "Blocked by your organization" stands in place of Add, as a quiet word with no control; "Mine" wins over the others.
That line leaves out what a runbook has none of; an item under ten says "Fewer than 10 adds", and one whose totals were never read says nothing of adds.
An added item with a newer version listed offers a primary `sm` Button "Update" there instead.
Why an Add was refused shows under the row as every Settings row shows an error.
The chevron points at the item's page and never turns.

**A panel's tile.**
The same box as a row, `ROW_GAP` apart, three across the settings column and two in the smallest window, never under 256 px wide.
One button holds the panel's picture, edge to edge from its top in a 4:3 space, on `--bg-0` where a short one ends, with a `--line-1` hairline under it, then the name, author and version and the line as a row says them; Under it the item's adds stand quiet at `--text-sm` at one end and Add, Update or the quiet word at the other.
The picture is the one for the window's theme, and nothing marks it as still being read.
With no picture, the same space is `--bg-2` with the panel's name at `--text-sm` / `--fg-3`: no icon, no words about why.

**An item's page.**
It takes the whole section's place, the tab strip included; Back and Esc return to the row, the scroll and the words typed.
Top to bottom, on the section's own ground:

1. A quiet button, a 12 px chevron-left and the tab's name, named "Back to Find"; the page opens with focus on it.
2. The name at `--text-lg` / 500 over "by {author}", with the row's adds and its Add, Update or quiet word at the other end.
3. The item's line at `--text-base`, then a panel's whole picture at the rail's 320 px with a `--line-1` border and `--radius-m`, over the quiet line "Made-up data, as this panel draws it."
4. "What is in it", then "About", each a `SectionLabel` over one `SettingRow` box holding a two-column list of quiet labels and values, `--space-3` between rows; the label column is at most 168 px.
5. "More by {author}", a plain list with no box: each item's name at 500, then its line, the first six with a ghost "Show all" after.

A runbook's box holds "First mate uses it when", "Crew who get it", its skills, card parts and panels under their counts, "Turns off" and "All files", and leaves out a row with nothing to say.
A skill is one button, its name at 500 then its line, that opens its text in the window's own reader; "4 files" is an underlined `--accent` button that lists them in place.
One quiet line under the box says it runs nothing, or that its panels do.
A panel's box holds the rows and words of its consent card: Reads, Uses, Moves, Changes, Keeps.
About opens with "Adds", the total and the last 30 days, only when the last 30 days are known, then holds the newest four versions with their days, License, and Repository as an underlined `--accent` link; a ghost `sm` Button "Report" ends it.
When nothing can be read, one line says why in the first box's place, with a secondary `sm` Button "Try again" where asking again can help.

**States.**
Before the first answer a list says "Reading the list…"; with nothing shared, "No runbooks are shared yet."
Out of reach, one quiet line under the field says "Could not reach the list.
Last read: {ago}." with a secondary `sm` Button "Try again", and the rows last read stay.
None of these is a warning: nothing of the person's is wrong, so no `--warn` and no box.

**Added.**
"Runbooks", then "Panels", each a `SectionLabel` over the rows those items have in Settings, Runbooks and Settings, Panels: who made it, from where and which version, what the list last said, then Update or Turn back on, and Remove, which asks once in the row.
The name of one added from Community opens its page, underlined only under the pointer.
Its GitHub address is the same underlined `--accent` link as Repository on that page; a folder or a package is plain text.
The shared copy of the person's own item adds one quiet `--text-sm` line under its row, "This is the shared copy of your own {name}, so you can remove it."
An empty list is one quiet line, "You added no runbooks yet."

**Mine.**
The same two lists of what the person made, each row a `SettingRow` with its name over one quiet line of how it stands: "Not shared.", "Being shared.
A card asks you before anything is public.", "Shared as version {version}, added 41 times.", "Shared as version {version}, added fewer than 10 times." or "You took it back.
People who added it keep their copy."
A row not shared has a secondary `sm` Button "Share"; a shared one "Share new version" and a ghost "Take back"; one under way, or withdrawn as harmful, has none.
The name of one the list holds opens its page, as in Added.
Take back starts the task whose card asks, so the row asks nothing itself and the button is never red.

Once a copy changed since the last share, the line says which: "Shared as version {version}.
Yours has changed since.", "Shared as version {version}.
The shared copy has a change yours does not." or "Shared as version {version}.
Both copies have changed since."
Its adds then stand beside the line as their own quiet text, "41 adds", `--space-4` apart with no mark between them.
"Share new version" is absent whenever the shared copy has a change, alone or with the person's own.
Under the line stands "What changed" in `--accent` behind a 12 px chevron-right that turns down as it opens, then, only when the person's own copy alone changed, a ghost `sm` Button "Keep to myself", which reads as working until its answer comes.
What changed opens in place in words, never as the lines of a file: each change's report or commit message in `--fg-1` over its day, its author and an underlined `--accent` link to its task or its commit, then "Files: {files}."
A change nothing describes says "Nothing describes this change."; when both copies changed, "Your copy" and "The shared copy" head the two parts at 500.
When a copy could not be read, one quiet line says why in place of a guess, with "Last read: {ago}." beside it where there was an earlier answer.
A proposed change waiting on GitHub is one underlined `--accent` link, "1 proposed change waits on GitHub".
The item's page holds the same line and parts under a `SectionLabel` "Your copy".

A listing of theirs that matches none of their items is a row of its own, "Shared as version {version}.
Which of your panels is it?", with a select of their items and "None of these" in the buttons' place.
A pick stays shown with `WorkingMark` before the select until the answer; the select keeps its focus and takes no second pick (`Switch.prompt.md`).
A match they chose offers a ghost `sm` Button "Unlink".

**The way in from Runbooks and Panels.**
Each of those tabs ends its own rows with a "Community" label over one `SettingRow`, "Runbooks people share" or "Panels people share", whose secondary `sm` Button "Open Community" lands on that list (`SettingsTabs.prompt.md`, "A landed row").
The landing marks the whole list with the accent bar alone, `--space-2` out from its boxes and its heading, with no tint.

**Words.**
Say shared, never plugin, extension or registry.
