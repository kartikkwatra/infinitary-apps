# Window too small

A `turn_failed` event may carry `windowTooSmall` beside `contextOverflow`, when the model's context window cannot hold the session's instructions, tool schemas and output limit together.
The home then opens no fresh conversation for the crewmate, since one fails the same way, and its wake and feed line say the task needs a model with a larger window.
An older home reads the event without `windowTooSmall`, as an ordinary context limit, and opens one fresh conversation as before.
A home hearing an older computer gets no `windowTooSmall` and treats the failure as an ordinary context limit, as before.
