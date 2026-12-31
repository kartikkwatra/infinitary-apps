# A story's risk and required actions

`prepare` and `merge-card` hold the whole story shape, `risk` and `requiredActions` included, because a command's schema reaches the crewmate only as its own help.
A field that has left the shape can still be read for work that began with it:
its tool lists it in `validationFields`,
the command takes its flag,
and neither help nor a template names it (`retiredFields`,
`src/core/axi/appToolCommands.ts`).
The host parses the whole draft and names the field it refuses (`stageChangePresentation`, `src/core/pi/changePresentation.ts`).
