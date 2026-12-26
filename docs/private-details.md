# Personal details on screen

A person who shares, records or streams their screen shows whatever the window draws.
So the window hides the personal details someone watching could use against them: email addresses, network addresses written as numbers (IPv4 and IPv6) and keys in a format a service issues.
Names, computer names, user names, a user name at a computer's local name (`sam@studio-mac.local`), local network names and folder paths stay drawn, since someone watching can do little with them.

## The one list

`src/shared/privateDetails.ts` is the one list of private details the app finds, read by every part that needs one:

- `PrivateDetailFinder` finds what a shared card's page hides (`docs/card-links.md`, "The Share panel"): paths, emails, network addresses, local network names and the first mate's computers' names, and keys by `KEY_FORMATS` (`src/shared/keyFormats.ts`).
- `onScreenDetails` finds what the screen hides, from `ON_SCREEN_PATTERNS`: keys first, then emails, then numbered addresses, an earlier pattern winning where two overlap, then the longer find.
  Four numbers starting with 0, such as the fork's build number 0.8.21.1, stay drawn as a version, since no computer but `0.0.0.0` has such an address.
  Paths are not among them, so an email inside a path is hidden while the rest of the path stays drawn.
  `ON_SCREEN_HINT` names a character run every pattern needs, so text without one is skipped unread.
- The `/feedback` guard (`docs/feedback.md`, "The guard") refuses what `onScreenDetails` finds, a user name at a local computer (`SSH_ADDRESS`) and home-folder paths.
- The listing check (`docs/personal-panels.md`, "Listing for others") refuses a public panel or runbook holding a key or a path `PUBLISHED_HOME_PATHS` finds, which reads code as written.

Every counted kind is found by its form, so the screen needs no list of identifiers from the first mate's computer.

## Bars

While details are hidden, each one sits under a bar: the `inf-private` CSS Custom Highlight (`src/renderer/src/app/private.css`), drawn in `--fg-3` over transparent words.
The bar changes only the drawing, never the markup, so copying, selecting and screen readers keep the real words.
A figure's text (SVG) draws its fill whatever a highlight's color says, so the figure's text element holding a hidden detail (its `<text>`, or the `<tspan>` the detail sits in) also carries `data-inf-private-figure`, which draws none of that element's words until the detail shows.
The bars sit above Find's own highlights.

`privateOnScreen.ts` reads the window: the shell, Settings, the rails and the card overlay.
Each card's page and each panel reads its own document the same way, through the frame bridge (`FRAME_PRIVATE_SCRIPT`, `src/shared/plugins/framePrivateScript.ts`), from the same patterns.
Both read a change to the page in a `MutationObserver` callback, which runs before the next frame is drawn, so no frame shows a detail that just arrived.

A desktop window's frame is born hiding: its document carries `data-inf-private` from its first words, before the host says anything.
The host's `theme` message then carries the window's choice and the words its labels say (`FramePrivacy`).
A frame born without the attribute, such as a shared card's public page or a phone's card, hides nothing.

## Showing a detail

Pointing at a bar shows a label saying what it hides, such as "Hidden email address.
Click to show it."
A click shows those words everywhere the window draws them, and does nothing else.
The keyboard's focus on a control holding a hidden detail says what it holds, and Enter shows it before the control acts.
The control is the focused element, or the row a list lights while it keeps the focus itself (`aria-activedescendant`); with nothing focused, Enter shows nothing.
Every Esc hides every detail shown again, in the window and in every page.
While a shown detail is still drawn in the window or any of its pages, Esc does nothing else; once every shown detail has left the screen, Esc also goes on to close the topmost thing (`docs/keyboard.md`).
A page tells the window whether it draws a shown detail (`private-shown`) and that Esc was pressed in it (`private-hide`); the window's `FramePrivacy.hidden` count moves on every Esc, and each page hides its own as it moves, and `FramePrivacy.shown` tells each page whether a shown detail is drawn anywhere, so its Esc is taken too.
Turning the switch on again hides every shown detail too.

A field holding a detail, such as the message box with an email typed in, draws dots until it has the focus.

## Stand-ins

Where hidden details must be told apart, such as two Subscriptions rows each named by an email, each draws a stand-in: Email 1, Email 2, Address 1, Key 1 (`PrivateText`).
A detail keeps its number for the window's whole run, in the order the window first drew it.
The real words sit beside the stand-in for screen readers, and a click shows them.
A native list's options, which no bar can cover, draw stand-ins too (`withStandIns`).

## Words the system draws

Words this computer hands the system to draw outside the window carry no detail the window hides while it hides them: each email, numbered network address and key becomes words saying what it was, such as "[hidden email address]" (`withoutPrivateDetails`, `src/shared/privateOutside.ts`).
They pass through one place in the main process (`src/main/host/outsideWords.ts`): every notification this computer posts, its title, subtitle and body, the asks-to-use-this-computer notification with Allow and Not now among them, and the reason a Touch ID, password or Windows Hello prompt shows.
A Linux polkit prompt shows the installed policy's own words, never a reason from the app.
They follow the window's look as it is drawn (`privateDetailsShown`); before the look is read, and in a program with no window, they hide.

## The switch

Settings → General → **Show personal details** is off from the start.
Command search's **Show or hide personal details**, ⌥⌘S, turns it on or off.
It is kept in the window's look (`privateDetailsShown`, missing meaning hidden), as the ambient music switch is, so a computer controlling another keeps its own.
Nothing stored or sent to a model changes: the switch changes only what the screen draws.

## What it does not cover

- Pictures: text inside a picture stays as drawn, and the switch's description says so.
- The phone apps.
- A detail split across two text nodes, such as an email with part of it in bold.
- Text in an attribute a person reads only on pointing, such as a `title`.
- Selected text, which draws in the selection's own colors.
- A list box (`select`) or an editable region (`contenteditable`) in a card's page or a panel, which draws neither bars nor dots; the window's own lists use stand-ins.
- A PDF's pages in the file viewer, which draw on a canvas.
