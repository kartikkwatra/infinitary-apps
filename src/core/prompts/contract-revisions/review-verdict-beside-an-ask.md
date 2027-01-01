# A review's verdict is handed on beside the ask its report makes

From #2386: a reviewer reported a finding its builder should fix and, in the same report, asked the first mate for an unrelated follow-up with `needs_firstmate`. The host saved the verdict on the builder's record and handed it to nobody. The builder sat idle, and the first mate's wake read like an ordinary report, so it relayed nothing.

A findings or blocked verdict now takes its usual way whatever else the report asks: the auto-fix findings go to the builder, a question goes back to the reviewer for its card, and a blocked review wakes the first mate. The ask is a wake of its own beside it. A clear review that also asks keeps its hold, since the builder would deliver the change on that pass before the ask is settled.

The Firstmate's prompt and tools are unchanged; the fixed context does not grow.

The `report` wake that carries a reviewer's ask gains one line, its one home (`reviewedText`):

- Beside findings or a blocked verdict: "Its review's verdict at <sha> is <verdict>. The host hands that verdict on separately, so do not relay it with your answer to the ask."
- Beside a pass: "Its review passed at <sha>, and the host has not told the builder: the pass waits for your answer to that ask. Once the ask is settled, steer the builder with the pass and the answer."

No served sentence is removed or altered.
