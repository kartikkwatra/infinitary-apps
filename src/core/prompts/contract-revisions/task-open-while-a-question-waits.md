# A task stays open while a newer question to its crewmate waits

INF-21903, the fix INF-21668 proposed, for outside request #3305.
An answer pressed Done closed its task while a newer question to the same crewmate had no answer, so the question was lost with the crewmate and its working copy.

The first mate is told of a choice whose task stays open for such a message by the same `answer_task_chosen` wake as for a card that still asks.
There `still_asks` holds `message`: who sent it, the response request it carries and the card it was typed under.
The wake says to act on the choice now without closing the task, and to close the task as answered once the crewmate has answered that message and finished, unless a later answer closed it first.
A crewmate hears the choice, or the Done, with the message it still owes an answer.

Home: the wake (`ANSWER_CHOSEN_MESSAGE_WORDS` and `messageStillAsksWords`, `src/core/orchestrator/captainWakes.ts`).
The wake for a card that still asks is unchanged, and the fixed context does not grow.
