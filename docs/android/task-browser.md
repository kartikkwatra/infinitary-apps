# A task's browser

The phone shows a task's browser and takes it over with the iPhone's three ways in, words, rules and gestures (`docs/ios.md`, "A task's browser"; `docs/task-browser.md`, "From a phone").
`PhoneBrowserPage` in the kit holds the page's fact, its newest picture and every ask; `PhoneBrowserScreen` and `PhoneBrowserGlassView` draw it in a full-screen dialog over the app.
Android's own parts of it:

- **The check before each take** is the system's question for a fingerprint, a face or the screen lock, of any strength the phone keeps (`ApprovalStore`).
  A phone with no screen lock says to set one, and asks nothing of the computer.
  A page taken on another screen asks the same question once before it can be used here.
- **Typing** goes through the view's own input connection, so the phone's keyboard commits whole words to the page; the field's kind picks the keyboard and what the phone's password app may fill.
  It asks the keyboard for no suggestions and no learning.
  Android can call the keyboard hidden for a moment while it opens, so one that leaves counts as hidden by the person only after 2 seconds without coming back (`KeyboardLeaves`);
  until then the button still says Hide keyboard, and a tap on a field brings the keyboard at once.
- **The address** opens over the site's name with the whole of it selected, so typing replaces it.
- **A long press** offers Copy, Paste and Select all in Android's floating toolbar.
- **The recent apps screen** shows no page:
  from Android 13 the app asks the system to leave its picture out while a page is open,
  and below it the page's window is marked secure,
  which refuses screenshots of it too.
- **The strip on a card** says the site and who drives it, read from its task's record (`CardBrowserStrip`, the kit's `browserLine`).
- **A keyboard** takes Ctrl or Meta with W to close, L for the address, R to reload and the brackets for Back and Forward; every other key goes to the page while the captain holds it.
- **Back** closes the page and keeps control, whoever holds it.
  Escape closes it only while someone else holds it, and otherwise goes to the page.

`PhoneBrowserTest` in the kit holds the iPhone's rules, and the `browser` part (`BrowserJourney`) signs in to the same local test site.
