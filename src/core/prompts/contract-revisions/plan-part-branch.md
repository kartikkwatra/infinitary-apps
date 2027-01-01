# A plan's part names the branch its change goes into

Outside issue #2427: an approved plan said its work goes into a named branch, and the started work went into the project's own, because only the plan's words held the branch and `start_plan` answered "Filed" while dropping one sent with it.

- A plan card's part takes `into` and `into_new`; their one home is the crewmate's `emit_card` `parts` parameter, and the card contract's plan paragraph names the branch among what a part declares.
- `start_plan`'s `changes` take the same two fields; their one home is the `start-plan` guide, and the card contract names the branch among the changes that need no new card.
- `update_task` refuses `into`, `branch` or `branch_from` beside `start_plan`, and any field of `changes` nothing reads, instead of filing without it; the refusal is the only place that says so.
- A pull request onto a branch other than the one its task was given is refused at the opening, the merge card and the merge, as the soft hold `other-branch`.

The first mate's guide grows by about 30 tokens, read on demand; the crewmate's `emit_card` parameter grows by about 35.
