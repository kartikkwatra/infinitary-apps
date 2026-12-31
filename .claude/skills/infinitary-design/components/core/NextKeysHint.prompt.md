The next-keys hint: once the window takes the first key of a two-key shortcut, a quiet strip at the bottom of the window lists each key that may follow and what the pair does (`docs/keyboard.md`, "Two-key shortcuts").
It replaces the old silent wait: the window waits with no time limit while the hint shows, so the hint is the one sign that a key is pending.
It is host chrome, never inside a card or a panel, and it shows on home and in Settings alike.

**The strip.**
Pinned to the window's bottom edge, `--space-4` in from each side and `--space-3` up from the bottom, over the rails, the cards and the main message, under command search.
`--bg-1` with a `--line-1` hairline, `--radius-m`, `--shadow-2`, and `--space-2` by `--space-3` of padding.
Where under 64 px are free below the message box it stands above the box instead, as wide as its keys, in the row the key reminder takes there (`KeyReminder.prompt.md`); keys that do not fit one row take two and may cover the pager's count.
It takes no pointer: a click passes through it to what is underneath.
`role="status"`, named "Next keys", so a screen reader hears it once as it appears.

**What it reads.**
First the pressed key in one lit `KeyCap` (an `--accent-dim` fill and an `--accent` border, the strip's only accent), then "then" at `--text-sm` / `--fg-3`.
Then one entry per next key, in the catalog's order and then the panels': its key in a `KeyCap` and the command's words at `--text-sm` / `--fg-2`, wrapping onto more lines when they do not fit, `--space-2` by `--space-4` apart.
A two-key shortcut whose first key holds ⌘ reads that way (`⌘K` then `S`); a plain first key reads as itself (`G` then `T`), and an arrow as its glyph.
Last, at the strip's end, one hint at `--text-xs` / `--fg-3`: "Esc cancels another key acts as usual".

**When it goes.**
A listed key runs its command and the strip goes; Escape ends the wait and the strip goes; any other key ends the wait and acts as it would have; the window losing focus, a navigation and recording a key end it too.
It appears and goes as a cut, with no motion.

**The cursor and visual mode strips.**
While the card cursor or visual selection is active in a card (`docs/keyboard.md`, "Selecting words by keys") and no two-key shortcut waits, the same strip shows the mode's keys instead, named "Cursor mode keys" or "Visual mode keys".
In Cursor mode, "Cursor" sits in the one lit `KeyCap`, followed by its keys at `--text-sm` / `--fg-2`: on prose under Vim and tmux `h j k l` Move, `w b e` Words, `0 $` Line start and end, `{ }` Questions, `v` Select, `V` Whole part where the card takes notes, `n N` Matches, and `Esc` Hide (or Leave outside Vim and tmux); under the other presets the arrows Move, `Home End` Start and end, `⇧← →` Select, and `Esc` Leave.
When the cursor rests on a decision option, the strip leads with `Space` Pick, `⏎` Pick and next, `1–N` Option (when two or more options exist), `{ }` (or `⌘J`) Questions, and Move before Select and Esc.
In Visual mode, "Visual" sits in the one lit `KeyCap`, followed by `h j k l` Move, `w b e` Words, `0 $` Line start and end, `{ }` Parts, `o` Other end (or arrows Move and `Home End` Start and end under the other presets), then `y` Copy, `⏎` Annotate where the card takes notes, `V` Whole part there under Vim and tmux, and `Esc` Back to the cursor.
It has no end hint, since Esc is listed, and it goes as a cut when the mode ends.
A two-key shortcut started meanwhile shows its own strip in its place until it ends.
