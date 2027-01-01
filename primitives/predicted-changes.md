# Predicted changes

A predicted change is a press the window draws as done before the first mate's computer has answered, and takes back if it was not done.

## Intended use

Make every press feel the same from any computer, however slow the link:
the window shows what the press changes within a frame,
and the first mate's computer stays the only one that decides whether it happened.
No control draws its own guess.
Each change request names what it changes in one table,
and one ledger draws the requests under way over what the first mate's computer last said.

## When to use it, and when not

Use it for a press whose result the window already knows from the press alone, such as a card put aside, a reply sent or a switch turned in Settings.
Do not predict what only the first mate's computer can judge, such as whether a merge lands or a sign-in works: its control reads as working within a frame, and nothing is drawn as done.
Do not predict an open: what it brings forward has to be read first.
Do not keep a flag, a hidden id or a copied list in a control to make it look quicker; class its request instead.
Do not queue a press for later: out of reach, it is refused where it is made, in words.

## Owner and entry points

- The table: `CHANGE_PRESSES`, `NOT_YET_MOVED` and `unclassedChanges` in [`../src/shared/changePresses.ts`](../src/shared/changePresses.ts), keyed by the contract's change channels.
  Its Settings rows, for sign-ins, devices, models, secrets, upkeep and knowledge too, stand in [`../src/shared/settingsChangePresses.ts`](../src/shared/settingsChangePresses.ts).
- What a card press draws and what shows it was done: `foldCards` and `cardEvidence` in [`../src/shared/intents.ts`](../src/shared/intents.ts), which the phones replay from the same fixture.
- The door:
  `createChangeDoor` in [`../src/preload/changeDoor.ts`](../src/preload/changeDoor.ts),
  which `createApi` puts under every request the desktop window and the browser page make,
  and which tells the page of each change before it leaves and once it is answered (`changes.follow`).
- The step every ledger takes: `stepPresses` in [`../src/renderer/src/app/pressSteps.ts`](../src/renderer/src/app/pressSteps.ts), pure.
- What a sender may ask of a request:
  whether its answer was lost,
  whether a change can be made now,
  and when the link is back (`sendWatched`,
  `linkNow`,
  `onLinkBack` in [`../src/renderer/src/app/sentChanges.ts`](../src/renderer/src/app/sentChanges.ts)).
- The cards' ledger: `stepLedger`, `drawnCards` and `drawnThread` in [`../src/renderer/src/app/pressLedger.ts`](../src/renderer/src/app/pressLedger.ts), pure.
- The pressed cards' pages: `selectSlots` in [`../src/renderer/src/cards/stageSlots.ts`](../src/renderer/src/cards/stageSlots.ts), given `pressedAway` from the ledger.
- The window's lists: `predictionSlice`, `sendPress` and `pressTogether` in [`../src/renderer/src/app/predictedCards.ts`](../src/renderer/src/app/predictedCards.ts).

- A saved view in Settings:
  `useSettingSave` in [`../src/renderer/src/settings/useSettingSave.ts`](../src/renderer/src/settings/useSettingSave.ts),
  over `SettingSave` in [`../src/renderer/src/settings/settingSave.ts`](../src/renderer/src/settings/settingSave.ts).

One writer: `predictedCards.ts` alone writes the drawn cards and threads, and each saved view in Settings has one `SettingSave`.
Code that needs what the first mate's computer really holds reads `homeCardsOf` or `homeThreadOf`, or a saved view's `saved`.

## Operations and lifecycle

A press is `sent`, then `accepted`, `refused` or `lost`:

- **Sent**: drawn over the last list, in the order made.
- **Accepted**: it stays drawn until a list shows it, or for 15 seconds (`PRESS_WAIT_MS`), then goes with nothing said.
  While updates its answer went ahead of are still on their way (`linkNow().behind`, `docs/connection.md`, "Pacing and liveness"), the wait starts over, since the list that shows it is among them.
  It also starts over while the window reads the cards again after a drop, until that read lands or fails.
- **Refused**, by an error or by a `{ refusal }` or `{ ok: false }` inside the answer:
  it goes at once,
  the card is back in its place with the words of the refusal,
  and in front unless the person has pressed something since.
  Its body never left: the stage keeps a pressed card's page alive, unseen,
  so the body that asked hears the refusal and has lost nothing its script held.
  Only the two pressed last are kept once they have left (`WAITING_LIMIT`),
  since the app serves few scripted pages at once;
  an older one comes back as a fresh page, with the same words of the refusal.
- **Lost**, when the connection went and the press's own answer never came:
  at the drop,
  or once the link is back for a reply, a button or a Got it,
  since the link then asks what became of it (`docs/connection.md`, "A message whose answer was lost").
  It stays drawn until a list asked for after that says whether it was done, or ends quietly when a list had shown it already.
  One lost while such a list is being read gets the next, asked for as soon as that one is in.
  One that was not brings the card or the words back with "Could not confirm the change", and is never sent again.

A list that shows the change, or a card that changed or left meanwhile, ends the press quietly.
Presses on one card's place settle in the order made, and so do the replies in one thread and the sightings of one card.
Several presses made as one, such as putting every card aside, are drawn in one move (`pressTogether`).

### A saved view in Settings

Each part of Settings reads one view, such as the accounts or the summary point, and `useSettingSave` keeps it.
`value` is the view with its presses drawn over it, and `saved` is the last one the first mate's computer sent.

- `save` sends a write whose answer is the new view; `send` sends one whose answer says only that it was done, and reads the view again.
- `draw`, given with either, is the view as the press leaves it.
  It sets what was asked and never flips or counts what it finds, since it is drawn again over later readings.
- Without `draw`, only the first mate's computer can judge the change: nothing changes on screen and its place is in `working` until the answer.
- `at` names the control's place, so a refusal's words (`errors`) stand beside it until that control is pressed again.
  A control in a row with others names it with `rowAt(row, control)`, and `errors` says all of the row's words at the row too.
  A line that reads several places says all of them (`allSaid`), never the first alone.
  Two controls never share a place: one's accepted press would take the other's words away.
- `after` names an earlier press this one means nothing without: it is drawn at once and never sent when that one was not made.

Writes leave one at a time in the order made, and the answer settles the press.
A press still waiting behind another when the link drops goes back with words, and is never sent.
A lost answer can reach the window before word of the drop, so it alone takes back what waits behind it.
Something with an effect of its own, such as what is read again when the view changes, follows `saved`, never `value`.

### Classing a change

A change request that joins the contract needs a row in `CHANGE_PRESSES`, or `pnpm check` fails.
Pick the first that is true:

1. `at-press`: the request alone says what changes on screen.
   For a card or a thread, give the function that reads the change from the request, and add its fold and evidence to `src/shared/intents.ts` when no kind there fits.
   For a saved view, say `over: "saved view"`; the press's own `draw` says what it changes.
2. `working`: only the first mate's computer can say what comes of it.
   Say why, and make its control read as working.
3. `nothing`: the person changed nothing they are looking at.
   Say why.

`NOT_YET_MOVED` names the requests whose presses still wait for their answer; it only shrinks.

## Authority

The ledger grants and decides nothing.
A drawn press is never read as consent, as a merge or as a saved answer: those are the first mate's computer's own records.
What a request may do, and to whom it answers, stays with its owner.

## Compositions

- Cards: put aside, bring back, Got it, close, a card's buttons, Merge included, a reply and a sighting ([cards-and-consent.md](cards-and-consent.md)).
- A window on another computer and the page in a browser take the same path as the first mate's own window ([the view](../docs/view.md), [the browser door](../docs/browser-door.md)).
- The phones keep a ledger of their own with the same rules ([the iPhone app](../docs/ios.md), "Changes show at the tap").

## Failure and recovery

A press that was not made says so where it was made:
on its card,
under its reply with the words back in the field,
or in a line above the message box when its card is not on the stage.
Those words go as the card is pressed again or replied to.
A button in a card's own body hears its refusal too,
and after a lost answer it hears nothing until a list says whether the press was made.
The card overlay leaves with its last card only once that card's press is settled,
since nothing else would show the refusal.
A lost answer that no list settles is asked about again every 15 seconds while the first mate's computer is in reach, so no press waits for good.
An older list still on its way when a newer reading overtook it can draw a card as it was for the moment until the lists behind it land.
Closing the window drops the ledger: the next one draws the lists as they are.
Why a press in Settings was not made is said once its place is gone too:
on the project's or the automation's line when only its page was left,
and otherwise in the window's one line for it, above the message box or at the foot of Settings (`pressNotice`).
A press whose answer was lost, in a part of Settings since left, is said there as not confirmed when the first mate's computer cannot be read.

## Uses

- The card stage and the list of open cards, by mouse, by key, from the call's voice and from a card's own page.
- The card panel over other apps, and a card's thread.
- Every switch, picker and row action in Settings.

## Checks

- [`../src/shared/changePresses.test.ts`](../src/shared/changePresses.test.ts): every change request a window can send has a class or is named as not yet moved.
- [`../src/renderer/src/app/pressLedger.bounded.test.ts`](../src/renderer/src/app/pressLedger.bounded.test.ts):
  every order of one or two presses on two cards,
  their answers,
  lists and one drop of the link,
  with what the link asks once it is back,
  over the real ledger,
  and what the window says of each once all has landed.
- [`../src/renderer/src/app/predictedCards.test.ts`](../src/renderer/src/app/predictedCards.test.ts): where a refused or unconfirmed press leaves its card and words.
- [`../src/renderer/src/cards/stageSlots.test.ts`](../src/renderer/src/cards/stageSlots.test.ts) and [`../tests/browser/card-refusal-same-body.test.tsx`](../tests/browser/card-refusal-same-body.test.tsx):
  a card pressed away comes back as the same page when refused.
- [`../src/renderer/src/settings/settingSave.bounded.test.ts`](../src/renderer/src/settings/settingSave.bounded.test.ts):
  every order of two moves on one saved view, their answers and one drop of the link, over the real writer.
- [`../tests/e2e/settings-presses.spec.ts`](../tests/e2e/settings-presses.spec.ts): Settings controls over a held, cut and slowed link.
- [`../src/preload/changeDoor.test.ts`](../src/preload/changeDoor.test.ts): what the page hears of each request, and in what order.
- [`../tests/e2e/card-presses.spec.ts`](../tests/e2e/card-presses.spec.ts):
  two apps over a held and cut link,
  and with the first mate's computer closed;
  [`../tests/e2e/browser-door.spec.ts`](../tests/e2e/browser-door.spec.ts):
  the same in a browser.

## Where the detail lives

- [The view](../docs/view.md): "Reaching the other Mac" and "Out of reach in the window".
- [The connection](../docs/connection.md): "Catching up", which order lists arrive in.
