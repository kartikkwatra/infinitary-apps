A device that lists this, `frame-parts` included, reads a click's short answer between the parts of a longer frame, marked with a line feed as a call's frame is (`call-between-parts.md`).
The home sends it ahead of every push and answer waiting, so a click on a slow link does not wait for a whole card list to arrive.
Only the answers to `inf:cards:act`, `inf:secrets:approvals` and `inf:secrets:decide` go this way, each at most 16 KiB.
A choice's answer goes only when the choice was taken and opens no task's browser, and a decision's only when the use runs and any saved yes was kept: a refusal or an error waits in line, since a push on its way may hold the very change it refuses for.
Such an answer may name in `after` the newest numbered push it went ahead of, so the device knows that what the click changed may still be on its way.
An `inf:replaced` push to such a device names in `by` the later whole list that carries what it did, so the device waits for that one instead.
A device that does not list it is answered after the frame already begun, with no `after`, as before, and an older home sends no answer between parts.
