# Showing a section of the card in front

A person on a call from a desktop window or a phone can ask to see a part of the card in front, such as "show me the storage format for the markers", and the card goes there.
On a desktop window the same move runs from command search as Go to a section in this card (`docs/keyboard.md`, "Command search").
A phone has no command search, so a finger's scroll stays its way by hand.

## What a section is

`cardSections` (`src/shared/cardBodySections.ts`) lists a card body's sections in reading order:
each heading,
each folded section by its summary,
each question by its legend and each figure by its caption,
or its label when it has none.
A section without words of its own is none, and neither is anything hidden or inside a drawing.
A heading's section runs to the next heading of its level or a higher one,
or to the end of what holds it,
with the folds,
questions and figures on the way;
every other section is what its element holds.
A section is named by its kind, its name, and which it is among how many of that kind and name (`CardSection`, `src/shared/cardSectionName.ts`).
Names are compared without spaces, since a browser and a parser place the space between a name's parts differently.
The card's page reads its own sections by the same rules and the same lists of elements (`FRAME_SECTION_SCRIPT`).

## What the voice is told

A window or phone that brings sections into view lists `call-voice-sections`.
Its call opens with `SECTION_CALL_SETUP`, whose `press` tool has the move `cards.show-section` with `section` and an optional `words`.
Its card note gives the card by section: each one's handle, kind and name with the words under it, up to `SECTIONED_NOTE_CHARS`.
Past that length the words stop at a sentence or a word, and the later sections are named without their words.
The served words (`SECTION_INSTRUCTIONS`) tell the voice to pick the section the person means,
to press its handle and never say it aloud,
to ask which when two fit,
and to move the screen only when the person asks to see,
show or go to something:
a question a section answers is answered from the note and moves nothing.

An older window or phone and GPT-Live, which calls no tool, keep the note of `CARD_NOTE_CHARS` without handles, and their voice never hears of the move.

## The handles

A handle, `s1`, `s2` and on, names one section of one card at one version for the whole call (`CallSectionHandles`, `src/core/call/callSections.ts`).
A revised card's sections get new handles, so one the voice read earlier never comes to name something else.
A handle the call never gave, one of another card, or one of an earlier version moves nothing, and the voice hears why (`SECTION_REFUSALS`).

## The move

`Calls` sends the window or phone the card's id, its version and the section, never the handle.
`showCardSection` (`src/renderer/src/cards/cardSection.ts`) runs it only while that card at that version is in front, and checks again after each answer it waits on.
The page opens the section and every closed fold holding it, and answers where it sits; a page that draws another number of that kind and name than was read opens nothing.
A section the page's own styles hide moves nothing either: the folds opened to reach it close again.
In the list view with the list at rest, the lit row's card, which the voice and Go to a section read, opens in front of it once its page has found the section, so a refused move leaves the list there.
The card then scrolls until the section stands at the top of what is read of it.

With `words`, the window matches the phrase in the words the page hands out, as Find does, and lights its first match inside that section alone.
The phrase itself never reaches the page.
When the section is taller than the card's sight, the card scrolls on as far as the lit phrase needs.
The light goes with the next key, scroll or move, or as Find opens, whose matches take its place.
A phrase the section does not hold lights nothing: the section still shows from its top, and the voice hears that the words were not found there.

The card overlay runs no section move, and the voice hears so.

## On a phone

The phone holding the call runs the move on its own card, by the same shared code: which section the page draws, which words to light and how far to scroll (`src/shared/cardSectionView.ts`).
Its card page (`phoneCard.section`,
`ios/Infinitary/CardRuntime/cardHost.ts`,
built into both apps) finds the section,
opens the folds holding it,
lights the phrase and answers where the section stands and how tall the card's body is with its folds open.
The app then waits for its view to grow that tall and scrolls the card with its own scroller (`showSectionByVoice` in `PhoneCardPane.swift`, `showSection` in `HomeScreen.kt`).
The app turns the card to its face and waits up to two seconds for the card's page to draw.
A card with no room on the screen, as under a keyboard that covers it, scrolls nothing, and the voice hears that it is still drawing.
It checks that the card at the version the voice read is still in front before it asks the page and after each wait (`PhoneVoiceMoves.sectionRefusal` in each kit);
otherwise nothing scrolls and the voice hears why,
in the phone's English words (`PHONE_VOICE_MOVE_REFUSALS`).
The light goes with the person's next scroll or the voice's next scroll or section.
A web view from before CSS highlights,
on an Android phone that has missed its updates,
lights no words:
the section shows from its top,
and the voice hears that the words are there and could not be lit (`unlit`).

## With another tab open on a phone

With another tab covering Home, or a task's record open, the phone tells the computer that no card is in front, so the computer refuses a section.
The voice goes to the card first, which brings Home forward and closes the record, over Home or beside it, and then shows the section.
The next, previous and next new card do the same.
Each of them,
and a scroll,
section,
turn,
minus or full size of the card in front,
also closes Settings,
Filter,
the Conversation or an Activity line's summary over it (`clearHome` on iOS,
`home` on Android);
a move to a record's tab closes none of these.
Every move on the card in front,
such as a scroll,
a turn,
a minus or a record's tab,
is refused by the phone while another tab covers Home (`voiceFront` on iOS,
`front` on Android),
since it would act on a card the person does not see.

## What is checked

`voiceShowSection.bounded.test.ts` presses every handle over every pair of bodies of up to two sections,
on the version the voice was told and on a newer one,
on that card and another,
on a call held by a window and by a phone,
and checks that the call sends only the section the handle named or nothing with the reason.
`tests/browser/card-sections.test.ts` asks a real card page for each kind of section,
with words it holds and words it does not,
and as read on another version,
from the stack and from the resting list,
and checks that only that section comes to the top,
only its own words are lit,
and otherwise nothing opens,
scrolls or is lit.

`tests/browser/phone-card-sections.test.ts` asks the phone's own card page for the same sections,
under a tall and a short screen,
on a page that lights words and one that cannot,
and checks that the place it answers is that section's,
with the lit words whole in sight,
and that a section it does not draw opens and lights nothing.
`PhoneCallTests` (iOS) and `PhoneCallTest` (Android) try every pair of two cards and four versions,
as the one the voice read and the one in front,
and check that only the same card at the same version is not refused.
`CallScreensTest` (Android) asks for the moves from Tasks,
and the call journeys on both phones ask for a minus there,
then go to the card and show its section.
