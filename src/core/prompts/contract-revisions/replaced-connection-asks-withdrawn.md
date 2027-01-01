# An ask kept for a replaced connection is withdrawn before a press

INF-18091, a defect the nightly session audit found: a connection replaced while its ask waited, as by pasting its key, left the approval card up, and the captain's press sent nothing.

What changed for the first mate:

- Once the connections kept change, each of its waiting integration asks kept for a connection removed or replaced since is refused and taken off its card, never moved to the connection now under the same id (INF-947).
- The `write-answered` wake carries `withdrawn` for such an ask and reads: the app took ask ID (call) off the captain's card before anyone chose, and sent nothing, with the why the click would have given, then "To ask again, call the integration again with a reason."

Homes: the wake alone; the prompt and the tools are unchanged, so the fixed context does not grow.

No served sentence is removed or altered; the wake gains one sentence for the new field.
