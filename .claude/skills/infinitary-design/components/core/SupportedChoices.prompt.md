A picker lists every choice the app supports, with what each one needs, never only the choices the person's sign-ins already reach.
A list of only what is reachable reads as all there is: a person with one sign-in sees one choice and never learns the others exist, and the first sign-in removes any line that named them.
Settings → Intelligence → Models → Live voice is the first list built this way (`src/renderer/src/settings/LiveVoiceGroup.tsx`, `docs/live-voice.md`, "Settings"), and Decisions the second (`src/renderer/src/settings/DecisionsGroup.tsx`, `docs/decision-models.md`, "Every provider in the list"); both draw their rows from `src/renderer/src/settings/SupportedChoices.tsx`.

**What decides ready.**
The computer that holds the sign-ins sends the whole list, one entry per supported provider in a fixed order, each `ready` with its choices or `locked` with a closed reason code read from typed facts (a plan, a key kind, a switch, a region).
The window draws what it is sent; it never guesses from names or words what a sign-in can reach.
Only a ready choice can be picked.

**The rows.**
The group's label at `--text-xs`, weight 500, uppercase with `--tracking-label`, `--fg-3`, and a one-line subtitle beside it.
Under it a `radiogroup` named by the group's label, its first row the choice the feature makes without a pick ("Calls off", or Decisions' "Auto"), so leaving it is a choice in the list and not a menu item.
Each provider opens with a `--line-1` hairline above it, its name in the label style and its state beside it in mono at `--text-xs`: "ready" in `--ok`, "not connected" in `--fg-3`.
A ready choice is a row with `role="radio"` and `aria-checked`: a 10 px ring (`--line-2`, filled `--accent` when checked), its name at `--text-sm` / `--fg-1`, and one `--text-xs` / `--fg-3` line under it saying what it can do and what it costs, joined by " · ".
A choice that failed its check adds one `--warn` line; the line under the row says what its newest check came to, and only under the row that was tried.

**Locked rows.**
A locked provider names the choices it would offer (or a plain name for them when only a sign-in can list them), then what it needs in one `--text-xs` / `--fg-3` line.
Each sign-in or key the person has that does not count gets one `--warn` line saying why in their terms: "Your Codex subscription does not include these voices.", or for a key another feature keeps, "Your Decisions Gemini key is kept apart; Live voice spends only a key added here."
A pick whose sign-in is gone says so on its provider's row.
One secondary `Button` at the row's end starts the unlock with a step the app already has: an Add-account arrival, a key dialog, or a form filled in for that provider.
Nothing locked is a radio; a provider nothing on this computer can unlock (no protected storage for a key) shows its need and why, and no button.

**The keys.**
Every row and button is in the tab order; Enter or Space picks or starts the step.
A command that sends the person here with nothing picked lands on the first choice to pick, or the first unlock button when none is ready, and opens any heading that hides the list.
The list is read again when the sign-ins change and when an unlock step closes, so a new choice appears without reopening Settings.
A kept key's Replace and Remove sit in a `RowMenu` on its provider's row, not on the group.

```jsx
<div role="radiogroup" aria-label="Live voice">
  <button role="radio" aria-checked="true">Calls off · Call does nothing until you pick a voice</button>
  <section aria-label="Grok"><span>Grok</span><span>ready</span>
    <button role="radio" aria-checked="false" aria-label="Grok Voice · Grok">Grok Voice …</button></section>
  <section aria-label="OpenAI"><span>OpenAI</span><span>not connected</span>
    <span>GPT-Live 1.2 and GPT-Realtime-2.1</span><span>Needs an OpenAI API key …</span>
    <span class="warn">Your Codex subscription does not include these voices.</span>
    <Button variant="secondary" size="sm">Add an OpenAI key</Button></section>
</div>
```
