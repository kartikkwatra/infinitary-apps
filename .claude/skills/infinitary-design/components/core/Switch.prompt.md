Toggle for settings rows; checked = accent fill.
A changing state label goes before the switch so the switch stays at the right edge as its words change; other labels follow it.
The production renderer supports `labelPosition="before"`; the design mock (`Switch.jsx`, `Switch.d.ts`, bundled preview) supports only the default label position and must not be used to preview this setting.
In Projects, “Ask before merging” is checked when the person is asked first, even though stored `autonomy: true` means the opposite.
The collapsed badge uses accent for “Asks first” and outline for “Merges on its own”, matching the expanded switch.
A switch that cannot be switched for a reason is marked off (`off`, with its reason as `note`), never disabled: it keeps its state's fill, dimmed as a disabled one is, stays a Tab stop, and a press does nothing; its reason shows on rest and the keyboard's focus and is its description.
A decision model use Infinitary needs to work, such as task classification, shows on and off this way, its note "Always on: Infinitary needs it to work."
A switch shows its new value at the press; it is never greyed or held while the change is on its way, and goes back with the reason beside it if it was refused.
Only a change the first mate's computer alone can judge waits: `pending` puts "Working..." before the switch at `--text-sm` / `--fg-2` (`WorkingMark`), and the switch keeps its value, its place and its focus and takes no press until the answer (`aria-busy`).
`WorkingMark` stands beside any other control with no label of its own to change, such as a picker; a button uses its own `pending` (`Button.prompt.md`).
```jsx
<Switch checked={v} onChange={setV} label="Track quota pace"/>
```
