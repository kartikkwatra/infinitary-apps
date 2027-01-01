# The Heartbeat tells the person when something outside has blocked running work for a day

A training run waited on an outside service that refused every request.
The Heartbeat listed the task 20 hours after the first refusal, with its hold and the count of refusals on the row.
The guide's third answer, let it wait because nobody can move it yet, settled the row until its standing time doubled, so the person learned of the block only by asking, 33 hours in.
The person chose to close that gap in the Heartbeat runbook, and not as something the app does for everyone.

What the first mate is now told, before it lets running work wait:

- Work out how long one thing outside its own and the crew's hands has blocked it, from the first failure in the task's record.
  A hold, a retry or a check-back does not restart that count.
- Over 24 hours: one note to the person with what blocks it, for how long and over how many tries, and each way around it with its cost, then `let_wait`.
- Under 24 hours: `let_wait` with `look_again` at the 24th hour, since the row could otherwise return much later.
- One note per block, and none when the person already knows or chose the wait, while someone outside is inside the time they were given, or for work not started yet.

Homes: the Heartbeat runbook's guide alone, read on a heartbeat turn while the runbook is on.
The rows, the `standing_work` note, `let_wait`, the core and every tool description are unchanged, so the fixed context does not grow and nothing is served with the runbook off.

Served sentences altered: none; the guide's new paragraphs stand between its three answers and "Letting a row wait is as good an answer as moving it."
