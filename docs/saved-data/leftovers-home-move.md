# What a close could not stop, in a first mate's move or a takeover

A first mate's move no longer carries a task's `crewmates/<task>/leftovers.json`,
a `leftovers.json.next` a write left,
or its marker in `crewmates/.left-behind/` (`staysWithComputer`,
`src/core/homeMove/record.ts`;
docs/leftover-programs.md,
"A first mate's move").
On the old home,
each task's file goes from `moved-away/<move>/crewmates/<task>/` to `work/first-mate-left/<task>/` in its work folder,
after what that folder keeps,
with its marker in `work/first-mate-left/.left-behind/`;
the file keeps its shape,
and a stop whose id is taken there takes the next free one.
The folder goes once a cleanup look has cleared it.
When a first mate comes back to that computer,
the hand-over writes each list into its own `crewmates/<task>/leftovers.json` again,
and the work folder goes aside as before.

A takeover rewrites the files it lays out from the copy, never the copy itself:
each task's `leftovers.json`,
its `.next` and its marker go,
since the old home's own record keeps them.

In the record,
a close report's `leftoversComputerId` keeps its shape:
at a move's stop each unresolved report saved as null names the device entry the old home made for itself,
and a move that does not finish names null again;
a takeover names the old home's way back,
or, with none, marks those reports resolved (`leftoversUnresolved: false`).
The hand-over names null again for the reports of the lists it brings back.
Resolved reports keep the computer they were saved with.

An older build ignores `work/first-mate-left/`: its work lists nothing from it, and a cleanup look there cannot reach it.
A record an earlier version set aside keeps its copy of each task's `leftovers.json`, which that move also carried, and nothing takes it from there.
The format revision stays at 1.
