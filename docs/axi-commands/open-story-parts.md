# A story's risk and required actions, as a tool

As a typed tool, `prepare_change`'s `story` leaves `risk` and `requiredActions` open and says they take `emit_card`'s shapes.
A session on tools holds both tools' schemas every turn, so it reads each shape once; the story's own words add the one key `emit_card`'s leave out, that a step's `completion` names its `kind`.
As a command, `prepare` and `merge-card` keep the whole shape, because a command's schema reaches the crewmate only as its own help.
Either way the host parses the whole draft and names the field it refuses (`stageChangePresentation`, `src/core/pi/changePresentation.ts`).
