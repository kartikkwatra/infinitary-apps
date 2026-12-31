# A hand-over also works from a phone

Outside request #1382: a task needed a website sign-in while the person had only their phone, and its request offered only the browser on a computer.
The iPhone, iPad and Android apps can now take over a task's browser (`docs/task-browser.md`, "From a phone"), so a crewmate no longer holds a step until the person is at a computer.
A site that signs in with a short-lived device code is quicker on a phone than its sign-in page, so the crewmate offers that way too.

The one served home is the description of `browser_handoff` on the crewmate's card tool, `BROWSER_HANDOFF_DESCRIPTION` in `src/core/pi/cardTool.ts`.
A crewmate reads it in `infinitary-card-axi emit --help --full`, so its fixed prompt, which carries only that description's `A hand-off is a decision` sentence, does not grow; the first mate's is unchanged too.

On a phone's call, a press by voice of a button that hands over the browser is now refused as the captain's own click on the screen (`clickOnly` in `CARD_ACT_REFUSALS`), no longer as one done on the computer.

## Served sentence ledger

- Added: The captain can take it over from any of their computers or from Infinitary on their phone or tablet, so never wait for them to reach a computer.
- Added: Where the site signs in with a device code, offer that beside the hand-off, with its page and code on the card.

No served sentence is removed or altered.
