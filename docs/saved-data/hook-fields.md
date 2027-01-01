# Hooks turned on with their fields

The `crew-hooks` settings row keeps each hook the person turned on (`docs/hooks.md`, "What a hook's fields do").
An approval with `args`, or with `fieldMissed`, sits under `withArgs` in its place in the list, and every other approval is saved as it was before `args` were read.
An older build reads neither,
leaves such an approval out,
and so never runs its command alone;
the hook shows as off there until the newer build opens again,
unless a hook is turned on or off in the older build,
which saves the list without it.

`fieldsRead: true` says the approvals were checked for `args` and `shell`.
A row without it comes from a build that read neither, so `HomeHooks` reads each approval's own settings file and marks one whose hook now holds either field with `fieldMissed`.
`fieldsUnread` lists the ids of the approvals whose settings file could not be read then, because it is not there, as on a drive not mounted yet, or is not JSON.
Each later start reads those files again, until one can be read or the person turns that hook on again or off.
Until then such an approval keeps running as it was saved, as does one whose settings file no longer holds the hook, which leaves nothing to tell by.
An older build that saves the row drops both, so the next newer build checks again.
