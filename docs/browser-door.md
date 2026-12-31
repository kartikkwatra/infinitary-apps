# The browser door

A browser the captain pairs opens their first mate as the desktop window does: the same window, drawn from the same build, as a view of the first mate's computer.
It comes in at the browser door, a listener of its own beside the device door (`docs/connection.md`), which keeps refusing every browser.

## Where it listens

The door listens at one fixed port,
`BROWSER_DOOR_PORT` (47624,
`src/shared/browsers.ts`),
and only while a browser is paired or a link to pair one is open (`startBrowserDoor`,
`src/core/connection/browserDoor.ts`).
A browser keeps its key for one origin, so the port never moves.

- **On the first mate's computer**: plain http on 127.0.0.1 and ::1, answered as `http://localhost:47624`, which browsers treat as a secure origin.
- **At the computer's Tailscale name**: https with TLS 1.3 on the Tailscale app's own addresses, with the certificate that app gives for the computer's name (`Self.DNSName`, offered in `CertDomains`).
- **At the built-in Tailscale device's name**:
  https with TLS 1.3 at `https://infinitary-<computer>.<network>.ts.net`,
  with no port,
  on connections that device passes the door ("At the built-in Tailscale device").

It never listens on a wildcard, a public or another private address.
While the captain lets any device open the address, Tailscale passes the door connections from the internet too ("Any device").
While it serves the Tailscale app's name,
a Linux home looks whether its own firewall may keep the port closed,
which under ufw it may only where Tailscale's own packet rules are turned off,
and Settings -> Devices then shows the one command that opens it (`docs/devices.md`,
"A home's firewall").
A paired browser counts as another computer's window, so an administrator's policy that allows no `computer-windows` (`docs/managed-policy.md`) keeps all of them closed.
Built-in Tailscale itself follows the policy for phones and computers that run work (`docs/devices.md`, "Built-in Tailscale"), so it can be on while the door stays closed there.

A link is handed out only at an origin the door holds the port at once it follows the open link (`HomeBrowserDoor.invite`,
`BrowserDoor.serves`):
on this computer,
127.0.0.1 and ::1 both,
or ::1 missing because the computer has no IPv6 loopback.
While another program,
such as another account on this computer,
holds the port there,
the panel says so with Try again and offers no link on this computer,
since that program's page would read the code.
The built-in Tailscale device's address takes no port on this computer, so the panel still leads to that one.
The door holds loopback whole or not at all:
while another program holds 127.0.0.1 or ::1 at the port,
it listens at neither,
so that program cannot pass a page of its own challenges from the door to sign with a paired browser's key.
The limit that remains:
while Infinitary is closed,
or while that program holds the port,
a page it serves at `http://localhost:47624` is the door's own origin to the browser,
and can use the key kept there,
though it reaches no first mate with it.

### At the built-in Tailscale device

While built-in Tailscale is on (`docs/devices.md`,
"Built-in Tailscale"),
its device listens on its own port 443 for the door and passes each connection over the helper's private local channel,
as it does the connection port (`TailscaleService.listen`,
`TailnetListener` in `src/core/connection/tailnetListener.ts`).
The port is the device's, on the Tailscale network alone: nothing on this computer listens at 443, and no administrator is asked.
The door answers such a connection with the same server, handlers and rules as one it accepted itself, so its name is one more of the door's own origins.
It listens there only while the door is open, the device runs and its certificate is kept.
A listen the device refused or ended is asked for again ten seconds later while the device still runs;
once its helper has ended, the door listens there again when built-in Tailscale next runs.

Beside each connection Tailscale says whose device it comes from.
Settings -> Devices shows that name on the browser's row while the browser is open, and nothing reads it to let a browser in.
A view without `browser-door-tailnet` in its contract changes gets the list without it.

Links and Settings use one name: the built-in device's while it is on with HTTPS certificates, and else the Tailscale app's (`HomeBrowserDoor`).
The door still serves the app's name while both run, so a browser paired there opens as before.
A browser keeps its key for one origin, so one paired at the app's name pairs again to open the built-in device's.

### Any device

The address opens only on the person's own Tailscale devices until they turn on **Let any device open your web address** beside it, in the panel's last step.
Tailscale's Funnel then also passes connections from any device on the internet to port 443 of the same name (`HomeBrowserDoor.doorAnyDevice`).
Tailscale's relays carry those connections sealed: the door's own certificate ends them here, and no relay holds its key.

What stands at the switch and what holds of it:

- **Who gets in does not change.**
  A stranger can reach the page and ask the door, and is refused by the same rules as anyone else ("Who gets in").
  Such a connection names no Tailscale caller, so nothing reads it as a device of the person's.
- **It is on for one name.**
  `AnyDeviceSwitch` (`src/core/browsers/anyDeviceSwitch.ts`) is the one writer of `userData/browsers/any-device.json`, which keeps the name it was turned on for.
  A computer that takes another name, or whose links move to the other Tailscale name, is not open there until the person turns it on again.
- **Nothing is open with nobody to open it for.**
  It opens only while a browser is paired or a link is open and the organization's policy allows a browser, as the door itself does.
- **Off closes it.**
  Turning it off answers once the way is closed, and ends every connection that came that way.
  One Tailscale still hands over as it lets go is dropped (`TailnetListener`).
- **Nothing outlives Infinitary.**
  Tailscale keeps a funnel only while the program that asked is there.
  The built-in device's helper also takes away a funnel setting that a helper that was killed left, as it starts and before each listen.

The two Tailscale names open it each in its own way:

- **The built-in device** listens with Tailscale's own Funnel listener (`listenFunnel`,
  `tailscale-helper/bridge.go`),
  beside its private one, and passes the bytes on undecrypted.
- **The Tailscale app** runs `tailscale funnel` in the foreground to a loopback port the door opens for it (`src/core/browsers/appAnyDevice.ts`).
  The command runs under the helper's `hold`,
  which ends it when Infinitary ends however that happens,
  so no port here stays open to the internet for whatever program takes it next.
  The person's own `tailscale serve` or `funnel` at port 443 is never replaced: Tailscale refuses, and the switch says it has not opened.
  This address has no port, so the link in the panel is made again at it;
  a browser paired there needs a new link once the switch is off.

Settings -> Devices hears where it stands on the browsers list as `anyDevice`, with the address links carry now as `address`:

| `anyDevice` | What the switch says |
| --- | --- |
| Absent | No switch: there is no address yet, or the first mate's computer is on an older version |
| `off` | That strangers can reach the page while it is on, and that only a one-use code gets a browser in, on or off |
| `opening` | That too, and that it is opening |
| `open` | That too, and that the first time can take ten minutes, as Tailscale's public names spread |
| `allow` | That too, and to allow it in Tailscale, with Open Tailscale at the page Tailscale names for Funnel alone |
| `failed` | That too, and that Infinitary keeps trying, which it does every ten seconds |
| `waiting` | That too, and that nothing is open with no browser connected |

While it is on and the panel shows no address, the switch stands in the browsers list, where it can still be turned off.
**Over the internet**, under the first mate's computer, names the address while any device can open it and says otherwise that it is not open.
A view without `browser-any-device` in its contract changes gets the list without both fields.

The door bounds what a stranger can use up: 256 connections at once from the internet (`ANY_DEVICE_SOCKETS_MAX`) and 10,000 unspent challenges (`CHALLENGES_MAX`), the oldest dropped first.
A connection may have four requests unanswered (`UNANSWERED_MAX`), answered one at a time, and one that takes nothing of its answer for 30 seconds is ended.
Every answer under way with one of the build's files shares one copy of it in memory,
and one more where the door unpacks it,
and sends it as fast as its caller reads (`src/core/connection/doorFiles.ts`).
A flood can fill the public way, and the private one goes on beside it.
Every answer says `noindex`, so search engines leave the page out.
The page names the app's version, which a stranger can read.

`src/core/browsers/anyDevice.bounded.test.ts` runs when it may be open over every short run of the switch, the policy, links, the device, its name and the network,
and `browserDoorTailnet.bounded.test.ts` asks the door's rules through this way too.
`browserDoorStrangers.test.ts` holds what a stranger can use up to these limits.

### The certificate

`HomeBrowserDoor` (`src/core/browsers/homeBrowserDoor.ts`) reads the Tailscale app on this computer every minute while a browser is paired or a link is open,
and never otherwise (`tailscale status --json`,
`src/core/browsers/tailscaleApp.ts`).
Every run of the app's command line sets `TAILSCALE_BE_CLI=1`.
The Mac app's program is its window and its command line in one,
and tells which it is asked for by a terminal's variables, such as `TERM` and `SHLVL`,
which Infinitary does not have when macOS opened it.
Without the setting it then prints that its window failed to start, still exits 0,
and the door would read no Tailscale.
It hears where the built-in device stands from its own status (`builtInReading`, `src/core/browsers/builtInTailscale.ts`).
The look at a Linux home's firewall also asks it whether its own packet rules are off (`tailscale debug prefs`,
`docs/devices.md`, "A home's firewall").
While a link is open and no name is ready, it reads the app every five seconds instead,
so the panel goes on by itself once someone allows a certificate on Tailscale's page.
A new link waits for the reading under way,
so the first link after a start already carries an address the computer can serve.

Only the captain's press beside the line that anyone can find the name asks for a certificate ("The steps to an address"),
of the Tailscale app (`tailscale cert`) or the built-in device (`TailscaleService.getCertificate`),
since Let's Encrypt writes every name it certifies into public certificate logs.
The certificate and its key are kept 0600 in `userData/browsers/`, and renewed the same way once they are within 30 days of expiring.
Each name has files of its own there, so turning built-in Tailscale on or off loses neither certificate.
A first certificate can take longer than the 30 seconds the helper gives one answer, so an ask that ran out of time is made again, up to four times, and one Tailscale refused is not.
An unpackaged run reads `INFINITARY_TAILSCALE_APP_BIN` in place of the installed app,
and every test run sets it to `none` unless a test names its own stand-in (`CLOSED_OWNER_READS`,
`tests/helpers/closedRun.ts`).

## Pairing

In Settings -> Devices, **Control from a web browser** makes a one-use link,
open ten minutes:
`http://localhost:47624/pair#<code>` on the first mate's computer,
and the same at the Tailscale name,
with its code to scan,
while the door serves that name.
The panel shows the address, or leads to one ("The steps to an address").
A link open while built-in Tailscale turns on, or its certificate comes, is made again at the name Settings now says.
The code rides the fragment, which no browser sends to a server.
A view on another computer offers only the Tailscale link, since localhost there names that computer.
On the first mate's computer the panel offers its own link by **Open** and **Copy** and never writes it out, so nobody types localhost into a phone.
When the Tailscale name turns ready while a link is open, or the address moves as any device is let in, the panel asks for a new link and then stops the old one, whose code opens nothing from then on.
In the other order no link would be open for a moment,
and with no browser paired the home drops its reading of the Tailscale app then,
so the next link would again be for this computer alone.
A link that runs out while someone is still on the way to an address is made again the same way.
The window counts a link's ten minutes on its own clock, from when it asked for the link:
a window on another computer may run ahead of the first mate's computer,
where every new link would read as run out already.
One that runs out with its address shown ends the panel, which then says so with Make a new one.

### The steps to an address

The panel shows one thing at a time to press or to wait for,
and goes on by itself where no press is needed (`webAddressStep` and `webAddressDoes`,
`src/renderer/src/settings/webAddress.ts`,
drawn by `WebAddressPanel.tsx`).
Its words never say certificate, port or DNS.

| The first mate's computer | The panel says | Its one press |
| --- | --- | --- |
| Has no Tailscale signed in | That Tailscale gives it a web address only the person's own devices can open, and that anyone can find the name | Sign in to Tailscale, which turns on built-in Tailscale and opens its sign-in page |
| Is starting built-in Tailscale | That Tailscale is starting | None |
| Waits for that sign-in | That the page is opening, then to finish on it | None, then Open the page again |
| Is on a network that gives no certificates | To allow secure web addresses once | Open Tailscale, at the page Tailscale names for that alone |
| Could have a certificate and asked for none | The address, and that anyone can find the name | Get my address |
| Is getting it | That it is making the address | None |
| Serves the name | The code, the address, how long the link works, and what to do on a device that cannot open it | Copy |

The time left and **Stop it** stand only beside an address, since before one there is nothing to use or stop;
until then the panel has **Cancel**.
Cancel before the sign-in ended turns built-in Tailscale off again if the panel turned it on.
Tailscale starts once more between the sign-in and running, so from then on the panel says it is making the address, and Cancel leaves Tailscale on (`signedIn`).

A name goes into public lists only after a press beside a line that says so.
Sign in to Tailscale says it of the name the built-in device takes (`tailscaleHostname`),
so a name that starts with it needs no second press,
with the number Tailscale adds where another device has the name already;
any other name stops at Get my address.
The panel speaks of Tailscale's sign-in page only after the press that asks for it, and only while Tailscale waits for the person there.
`src/renderer/src/settings/webAddress.bounded.test.tsx` runs the three rules, the time left's too, over every combination of what the computer can answer and what the person can have pressed.

The page that allows certificates is the one `tailscale serve` prints (`HomeBrowserDoor.tailscalePermissionPage`):
the built-in device's helper asks Tailscale for it (`permission`,
`tailscale-helper/main.go`),
and the app's command line does with `tailscale debug localapi`,
since `tailscale serve` itself would change what the computer serves.
Only an https page at `login.tailscale.com` opens;
for anything else, or no answer, Tailscale's DNS settings open, which hold the same switch.

A step that failed says what happened with **Try again**:
Tailscale could not be reached or did not start,
it refused the certificate,
or another program holds the door's port and only the Tailscale app could give an address.
Anywhere else a held port stands in the way of a browser on the first mate's computer alone, and that row says so with its own Try again.
Where this build has no Tailscale of its own and no Tailscale app answers, the panel offers Tailscale's download page.

"Here" is always the first mate's computer,
so a window on another computer names that computer in these lines where its own window says this computer (`useHereAs`,
`src/renderer/src/devices/useFirstMatePlace.ts`).

### The key

The page the link opens makes a P-256 key with WebCrypto,
non-extractable,
keeps it in the origin's IndexedDB (`src/web/browserKey.ts`),
and sends its public half with the code and its own name,
such as "Chrome on Mac" or "Safari on iPhone" (`src/web/browserName.ts`),
to `POST /browser/pair` (`BrowserPairing.claim`,
`src/core/browsers/browserPairing.ts`).
`BrowserPairing` is the one writer of `userData/browsers/browsers.json`, which keeps each browser's id, name, public key and when it paired; a link is kept in memory as its code's SHA-256 alone.

Settings -> Devices lists each browser, whether a tab of it is open now, and Remove.
Remove takes its key off the list before anything hears of it, and the connection closes its tabs in the same call with `unpaired`; the page then forgets its key and says so.
A tab closed before Remove still holds the key:
when it opens again,
its challenge names its browser,
the door answers `not-paired`,
and the page forgets the key and says it is not paired,
rather than dialing again.
Those last words take the whole page,
so the window's scripts draw nothing over them however late they arrive (`endWith`,
`src/web/bridge.ts`;
`tests/e2e/browser-door-reopened.spec.ts`).
Leave in the browser's own Settings takes it off the list the same way.
The list is one Tab stop (`docs/keyboard.md`).

## Who gets in

Every refusal happens before any frame (`admitBrowser`, `src/core/connection/browserAdmission.ts`):

| The request | Answer |
| --- | --- |
| Names a Host that is not one of the door's own (a name that only resolves here, DNS rebinding) | 421, and 403 on an upgrade |
| Carries an Origin that is not the origin of that Host | 403 |
| Asks for a challenge, a pairing or the connection, or says a notification was shown, without that Origin | 403 |
| Names a challenge the door did not give that origin, already spent or older than 30 seconds | 401 |
| Names a browser not paired now, or a signature its key did not make | 401 |

Each connection asks `POST /browser/challenge` for a fresh nonce and signs `infinitary-browser-door 1`,
its origin and the nonce (`browserProofText`),
then opens `/connection` with its id,
the nonce and the signature.
A nonce opens one upgrade at most, whatever its signature.
`src/core/connection/browserDoor.bounded.test.ts` runs the rule over every combination of Host, Origin, path, challenge, browser and signer up to its bound.
`src/core/connection/browserDoorTailnet.bounded.test.ts` asks each case directly,
through the built-in device for each kind of Tailscale caller,
and as any device on the internet,
and all must answer alike.

The door hands the socket to the connection as a view (`acceptBrowser`, `src/core/connection/connection.ts`), which checks once more that the browser is paired now.
A browser asks as a phone does: it is the captain, reaches only `reach: "views"` channels, and never opens the secrets page.

## The page

The page loads the window's own scripts and styles, and its entry, `src/web/bridge.ts`, built on its own (`scripts/web-bridge.ts`), from a packed copy ("The files a browser keeps").
The door serves `out/renderer` for what that copy does not pack, such as typefaces, and `out/web` for the page's worker, manifest and icons and its opening screen's script,
`opening.js`,
built on its own too.
Its page (`browserPage`,
`src/core/connection/browserPage.ts`) names every script and style sheet the window starts with,
so the browser asks for them together (`modulepreload`, `preload`) and runs them once the bridge loads them,
and carries the window's content security policy with `connect-src` naming only the door's own origin,
`manifest-src 'self'` for the manifest a Home Screen reads,
and `frame-ancestors 'none'`.
Every answer says `nosniff`, `no-referrer`, and same-origin for its resources and its opener.

The bridge (`src/web/bridge.ts`) runs before the window's scripts and gives them what the preload gives the desktop window:
`createApi` (`src/preload/api.ts`) over the connection (`DoorLink`,
`src/web/doorLink.ts`),
with the hello a desktop view sends,
its pushes and its `live` frames.
A dropped connection dials again with a fresh challenge; an `unpaired` close ends the page.
While it is down, a read waits for the next welcome and a change is refused at once,
as in a window on another computer (`DoorLink.ask`,
`src/web/doorLink.ts`).
A `controlOff` close,
while an administrator's policy asks for a yes on this computer,
keeps the key:
the window says control is off as a computer's window does,
and dials again at the slowest wait,
and the yes there names the browser by its name in the list.

One try to connect is given up after 20 seconds, since a network that drops packets answers nothing, and the next follows by itself.

### The files a browser keeps

The build also writes `out/browser`, a packed copy for the door alone (`scripts/browser-copy.ts`):
every script and style sheet of `out/renderer`, languages included, and `out/web/bridge.js`, without comments and spacing and in Brotli.
The desktop window's own files stay as they are.
Every function keeps the name its script gives it, since a stack trace in WebKit shows that name.

The door serves the copy under `/app/<id>/`,
where the id is a hash of every file in it (`browserCopyId`, `src/core/connection/browserCopy.ts`).
A file there says `immutable` for a year, so a browser downloads it once,
and an update that changes any file changes every address the page names.
Typefaces and other files that are neither script nor style sheet are served there too, from `out/renderer`.

- A browser that names `br` in `Accept-Encoding` gets the file as it is in the copy; for any other, such as Safari over plain http, the door unpacks the same file.
- The door checks each file against the copy's list before it answers, so files an update replaced under a running app are never kept by a wrong name.
- An asset asked for under another build's id, by a tab opened before an update, is served from `out/renderer` while this build has it, and is not kept.

Every other answer says `no-store`: the page, pairing, challenges, frames, the worker, the manifest and its icons.
`browserCopy.bounded.test.ts` checks this over every kind of answer, and that one address never means two contents.

### The opening screen

The door's first answer already draws and says something, before any script or file of the window arrives:
the first mate held still and one line,
with their styles in the page (`openingMarkup`,
`src/core/connection/openingPage.ts`).
Its script (`src/web/openingScreen.ts`) sets the colors and language the window last had in this browser before the first paint, then follows the start.
Where that script takes longer than a second the screen shows without it, and where it never arrives the bridge starts the same code.
The page's script policy stays as it is, since the script is a file of the door's own.

| What happened | The screen says |
| --- | --- |
| Nothing yet | Reaching the computer, by the name this browser kept from its last visit, else your first mate's computer |
| The computer answered | Loading your cards |
| Files are still on their way after 3 seconds | Loading Infinitary, with the percentage that arrived, over a bar |
| No answer for 10 seconds, or the browser says it is offline | Out of reach, what to check, and Try again, while it goes on trying by itself |
| A script or a style sheet did not arrive | That part of Infinitary did not arrive, with Try again |
| An administrator's policy waits for a yes on that computer | That it waits for that yes |
| The browser pairs, or is not paired | The bridge's own words, in the same look |

The screen leaves once the first card is drawn, or the stage without one, and every style sheet the page named has arrived, and covers the window never after;
a read of the cards lost with the connection keeps it up until the read is asked again, while one the computer refuses ends it;
only the page's last words, such as that the browser is not paired, take the whole page (`followWebOpening`,
`src/renderer/src/app/webOpening.ts`).
What it says is decided in one pure function of the events so far (`src/web/openingState.ts`),
and `src/web/openingState.bounded.test.ts` runs every order of up to five of them.

- **The count.**
  The page's facts carry each file the window needs to draw with its bytes in the packed copy.
  The script counts a file when the browser reports it finished, one kept from an earlier visit included, so nothing is downloaded a second time to be counted, and the count moves file by file.
  The page names the script before every other file, so a slow connection brings it first.
- **Whether the computer answers.**
  Until the window can be read, the script asks the door every three seconds for its own file's headers alone.
  Once the bridge dials, only the connection's own answer says the computer can be used.
  Time the page slept through, as a phone's does behind another app, is not counted as silence.
- **Try again.**
  It dials at once (`DoorLink.tryNow`).
  Where only a fresh page helps,
  because a part failed or the bridge never ran,
  the page starts over at the door's next answer,
  but never while it pairs or asks for a link,
  since the link's code has left the address by then.
- **What the browser keeps.**
  One entry in its local storage holds the colors, the language and the computer's name, written by the script alone.
  The name goes when the browser's key does.
- **The words.**
  They come from the catalog in every language, inlined in the script (`scripts/generate-messages.ts`), and `scripts/web-bridge.ts` refuses a build that uses a message the inlined catalog lacks.

The script, the bridge and the window are separate builds, so they speak only through events on the document (`src/shared/browserOpening.ts`).
`tests/e2e/browser-door-opening.spec.ts` and `tests/e2e/browser-door-reopened.spec.ts` drive it in a paired tab.

## What stays with the app

A request the desktop app's own program answers is answered in the page (`answerHere`, `src/web/standIns.ts`), in the way that hides what a browser cannot do:

- no dictation (`voice:recognizer` says none and its switch reads off, so Settings and settings search draw no Dictation row), no card overlay key, no Dock, Start at login or updates of its own;
- the window's look kept in the origin's storage, as a desktop view keeps its own;
- the browser's own file picker and downloads in place of the desktop's dialogs and Downloads folder;
- a card's link opened in a new tab, plain http only for this computer's own names and those the Private sites list covers (`opensFromCard`, `src/core/openExternal.ts`);
- the browser's own file picker for a page the captain holds that asks for a file (`FilePicks`,
  `src/web/filePicks.ts`;
  `docs/task-browser.md`,
  "A page that asks for a file"),
  in the newest tab of that browser,
  and none when that tab was not just pressed,
  since a browser opens its picker only after a press (`tests/e2e/browser-door-page-file.spec.ts`);
- no camera or microphone for a card's own code (`StackedCard.tsx`):
  its ask is refused,
  since the hold that ends a capture as the computer locks or sleeps is the desktop program's;
- no press the page gives itself,
  since a browser lets no page do that (`plugins.pressForSound` does nothing there):
  a panel the captain has pressed in before starts its own sound only as that browser's autoplay rule lets it,
  which can take a new press in the page (`docs/live-prototype-security.md`,
  "Sound");
- no Minimize, Maximize or Close window buttons, and no Open Screen Sharing beside a Mac's permission question (`inBrowser`, `src/renderer/src/design/core/desktop.ts`);
- the keys the window takes anywhere, matched in the page.

What the first mate's computer takes from a window, such as notes on a card or files with a choice, the page reads from the welcome by the same function a computer that controls it does (`homeTakes`,
`src/shared/homeTakes.ts`),
so a browser offers it too.
It leaves out what only the desktop program can carry out: resetting Infinitary, an administrator step, moving the first mate to another computer, and dictation from a panel.
Each field it never says is named with its reason (`BROWSER_NEVER_SAYS`,
`src/web/thisMac.ts`),
and `src/web/thisMac.test.ts` fails when a computer's window has one the page neither says nor names.

## On a phone's screen

A paired browser narrower than 960 px, the desktop window's smallest width, draws the phone layout (`PhoneShell`,
`src/renderer/src/phone/PhoneShell.tsx`):
the iPhone app's screens as the design skill's `components/devices/PhoneView.prompt.md` describes them, in one column at most 560 px wide.
`usePhoneLayout` (`src/renderer/src/phone/phoneLayout.ts`) is the one gate, so turning a tablet across 960 px changes the layout in place.
The desktop app's own window never takes it, whatever its Size does to the page's width.

- **One bar.**
  Settings, the tabs (Home, Tasks, Activity, and Panels while another panel has something to draw) and Filter while two projects are active.
  Under it stand the reach line, while the first mate's computer is not simply live, and the focused project.
- **Home is the window's own.**
  The stage, the crew's scene and the message box are the ones the desktop layout draws, mounted once and inert behind another tab, so a card's body and the crew run on.
  Opening the page raises no keyboard: focus starts on the stage, never in the message box.
- **Tasks and Panels are the rails' panels**, in the column under their own headers (`PanelMount`'s `column`).
  Tasks is always open and its header keeps Search alone, as the phone apps' Tasks has it.
- **Settings is one sheet**, whose two sides are the first mate's computer and this phone.
  This phone holds Notifications, the browser's own ("Notifications", below), by the same reading as Settings -> Devices (`useNotificationsHere`, `src/renderer/src/settings/notificationsHere.ts`).
  Its pages read the same functions the phone apps' pages do (`src/renderer/src/settings/phonePages.ts`).
- **The words** are the phone apps' own, from the same catalog (`docs/i18n.md`, "On the phone").

A window command for a part no phone page has does nothing there, and one for a card or the message box shows Home first (`phoneCommand`,
`src/renderer/src/phone/phoneCommands.ts`; `docs/keyboard.md`, "On a phone's screen").
No key cap is drawn beside a control.

A finger turns the cards (`src/renderer/src/phone/swipes.ts`): past 35% of the card's width, or on a quick flick, the next or previous card comes, as the pager's arrows do.
A card's body is a frame, which keeps its touches from the page, so a document a paired browser loads carries a small script that says a sideways drag to the window (`src/shared/browserSwipes.ts`).
The policy admits it by its hash, and only the first channel it sends counts, so a body's own script gains no more than turning the card it is on.
The phone apps' and the desktop's documents never carry it.

What the iPhone app has and a browser's page does not:
dictation,
scanning a code,
Face ID,
widgets and Shortcuts,
Swipe to decide,
a text size of its own,
and approvals the app keeps in the phone's own keychain.

`tests/browser/phone-layout.test.tsx` drives the layout at 393 × 852 and across 960,
and `tests/e2e/browser-door-phone.spec.ts` a real paired tab.

## Pages it would open

A page the first mate opens for a request, such as a sign-in's, reaches every tab and computer that controls it, and opens in a new tab here (`HomePages`,
`src/web/homePages.ts`).
Only the tab that was just pressed opens it, and never one a welcome sent again after a drop.
When the browser blocks it, a strip at the bottom of the window shows its address to press (`showBlockedPage`,
`src/web/blockedPage.ts`).
A link the captain presses in the window does the same (`openPage`):
Safari blocks a plain http one to a listed private site, since the page asks the first mate for the list between the press and the new tab.
A page cannot listen for a sign-in whose browser returns to the first mate's own loopback address,
so until that sign-in ends, Settings → Integrations asks for the address the browser ended on (`docs/view.md`, "A sign-in that returns to the first mate's computer").

A message with many pictures or long files leaves the page in parts, packed by the function a computer uses (`packInvokeFrames`;
`docs/connection.md`,
"A request longer than a frame").

## Watched pages and calls

The page keeps two rules of a window over a connection with the desktop program's own code:

- **A task's browser.**
  Its pictures come to the window that watches it,
  and the page asks for each watch again on a new connection,
  since the first mate forgot it with the last one (`BrowserWatches`,
  `src/main/view/browserWatches.ts`;
  `tests/e2e/browser-door-page-file.spec.ts`).
- **A call with the first mate.**
  The tab plays the voice and opens this browser's microphone under the browser's own permission.
  When the connection drops,
  the page ends the call in the window,
  which gives the microphone back and says The call dropped (`CallsOverLink`,
  `src/main/callsHere.ts`;
  `tests/e2e/browser-door-call.spec.ts`).

## Frames

A browser cannot load the desktop's `app-frame:` scheme,
so the door serves that scheme's hosts to each paired browser under `/frame/<key>/<host>/` (`BrowserFrames`,
`src/main/frames/browserFrames.ts`),
and the page's policy names `/frame/` wherever the window's names the scheme.
The key is random, made by the home for that browser while it is paired, and said in that browser's welcome (`frameKey`), before any push, so every card drawn after it loads from it.
Removing the browser forgets its key and ends its mounts; the app's next start makes a new one.

- A card body with a script or a project's typeface,
  and a panel,
  mount through `inf:browsers:frame-mount` and `inf:browsers:frame-unmount` on the browser's own connection:
  the window's frame mounts (`FrameMountRegistry`),
  held by that browser,
  which alone reaches them,
  and ended when its connection drops.
  A card's code library is read, checked and put in its document first, as in the app;
  a binary file it names is asked for on the browser's own connection (`inf:cards:library`).
- A served document keeps the desktop's policy with each scheme address at the browser's base,
  its inline scripts' hashes made again for the addresses they now name,
  and `sandbox allow-scripts` in its policy,
  so it has no origin even opened outside its frame.
  Its import map names each pinned module at the scheme's address its modules import,
  mapped to the base,
  since a browser maps a whole prefix only for schemes of its own;
  module bytes are never changed,
  so their integrity pins hold.
- A `srcdoc` card body the window writes itself (`windowFrameDocument`,
  `src/shared/browserFrames.ts`) loads its pictures,
  typefaces and policy from the base,
  while its scripts and `data-inf-` names stay at the scheme,
  so their hashes and the names they match hold.
- A frame's message reads its addresses back at the scheme (`windowFrameMessage`),
  and the window maps one again only where it loads it (`windowFrameText`):
  the picture viewer,
  the task files,
  a marked copy,
  a sound clip,
  a mount's frame.
- Every message the window sends a frame goes through `postToFrame` (`src/renderer/src/plugins/frames/postToFrame.ts`),
  which maps each scheme address it names to the base,
  so a panel loads the pictures its reads name.
  `scripts/frame-addresses.ts`, part of `pnpm check`, refuses a load site or a frame post that skips the mapping.

Every frame answer says `nosniff` and `cross-origin` for its resources,
so the frames' opaque origin reads it,
and comes only to a request whose `Origin` is the frames' `null`,
the door's own or absent.
The file viewer is the desktop program's still: a card file a browser opens says it cannot be viewed here.

## Notifications

A paired browser can be notified of the first mate's cards while its page is closed.
The computer sends them itself, straight to that browser's own push service by Web Push (RFC 8030), with no relay of ours.
It sends the moments a phone hears, in the words a computer's notification shows, held by the same rule while someone is at a computer (`docs/phone-push.md`, "When the computer sends").
An open page counts as a computer: it says someone is there while it is in front and was touched in the last five minutes (`PagePresence`,
`src/web/pagePresence.ts`).

There is no switch of ours for it.
In the browser, Settings -> Devices, or on a phone's screen Settings -> This phone -> Notifications, offers Turn on notifications until the person has answered that browser's own question;
after that the browser's setting for the page decides,
and the line says so when it blocks them.

### Where a card is posted

A browser hands the computer an address to post to, so the computer posts only to the push services it knows, over https at the default port (`pushServiceOf`, `src/shared/browserPush.ts`):

| Browser | Its push service |
| --- | --- |
| Chrome, and the browsers built on it that use Google's | `fcm.googleapis.com` |
| Firefox | `updates.push.services.mozilla.com` |
| Edge | a host under `notify.windows.com` |
| Safari | a host under `push.apple.com` |

It asks that of an address when the browser hands it and again at each post, and follows no redirect.
`src/shared/browserPush.test.ts` tries every way of writing an address against known and other hosts.

The computer makes one P-256 key pair of its own the first time a browser asks, and signs each post with it (VAPID, RFC 8292), naming the product's site as the contact and never the person.
A card is sealed to one browser's own key (RFC 8291,
`aes128gcm`;
`src/core/browsers/webPush.ts`),
so the service reads the computer's public key,
when a push came and about how long it is,
never a word of it.
A push the service cannot deliver is kept for a day, and a newer one about the same card takes its place.
When a service asks for a pause or does not answer, `BrowserPushes` (`src/core/browsers/browserPushes.ts`) tries once more after it, unless the card was seen meanwhile.
It asks that of the card stack as the try comes due.
A later answer can move a service's pause on; a card that comes due inside it waits for the rest, and that wait spends no try.

`BrowserPushRecords` (`src/core/browsers/browserPushRecords.ts`) is the one writer of `userData/browsers/push.json`, kept 0600 and holding the computer's keys and each browser's address and keys.
The file names the data folder and computer it was written for,
the computer by the same identity the phones' `push-home.json` keeps (`docs/phone-push.md`),
so another hostname loses nothing:
a copy of the folder,
or the folder on another computer,
reads no browser from it and makes keys of its own.

### When it ends

- **Remove**, or Leave in the browser, drops the browser's address in the same call that takes its key off the list.
  A card held or waiting for a later try is posted nowhere after that; `src/core/browsers/browserPushes.removal.bounded.test.ts` runs every order of those events.
  The page, once it hears, ends its subscription at the push service and removes its worker.
- **The service says the address is gone** (404 or 410): it is dropped, and the page makes a new one when it next opens.
- **A policy that allows no `computer-windows`**, or that waits for a yes on this computer: nothing is posted, and a post under way ends.

### What the browser shows

The page's worker (`src/web/notificationsWorker.ts`, served at `/browser-notifications.js`) shows each card.
One card has one notification, which an answer under it replaces.
A press brings an open tab of the page forward at that card, or opens a new one there.
The worker answers no request of the page's, so what the page loads never depends on it.

Once it has shown one, the worker says so to `POST /browser/shown` with a receipt only that push carried, and Settings -> Devices gives that browser's row the time.
A push service taking a post does not count as shown.
A browser out of the computer's reach keeps its newest receipt, and the page says it when it next opens.

What it does not do:

- a notification stays until it is pressed or dismissed, even after its card is seen elsewhere, since a browser ends a subscription whose pushes show nothing;
- an address a push service replaces while the page is closed reaches the computer only when the page next opens.

`tests/e2e/browser-door-notifications.spec.ts` drives all of it with a push service of its own (`INFINITARY_BROWSER_PUSH_SERVICE`), which takes the place of every real one in a run that names it.

### On an iPhone or iPad

An iPhone or iPad notifies only for a page added to its Home Screen, and Settings -> Devices says so once a browser is paired.
That page keeps its own storage, apart from Safari's, and no link opens it, so it holds no key until it pairs there:
it asks for a link from Control from a web browser, pasted (`src/web/homeScreen.ts`; `tests/e2e/browser-door-home-screen.spec.ts`).
Safari can stop notifications without telling anyone, which is why the row says when one last showed.
Safari also forgets the storage of a page not on the Home Screen after seven days unvisited, and the browser then pairs again.

## Focus in a browser

The app has Chromium refuse a frame's script the window's focus (`FRAME_ALLOW`; `docs/ui-plugins.md`, "Focus and the frames").
Chrome and Edge from version 158 refuse it too, except for about five seconds after the captain's click or key in that frame, which the window does not spend there (below).
Safari, Firefox and older Chromium let a card's or a panel's script take focus,
and with it the keys typed next and everything the window takes only from the frame that holds its focus:
a link, words for the message box, a step to the card's default button, a panel's task moves.

So in every paired browser the window asks for proof (`guardFrameEntry`, `src/renderer/src/plugins/frames/frameEntry.ts`; `framePress.ts` beside it).
A frame counts as holding focus only when the captain pressed in it, when Tab moved into it, or when the window moved focus there.
Each press or Tab explains one move.
A frame's bridge says its presses on a channel it hands the window with its first message, before any other script of the document runs,
so a script cannot speak on it.
It says there too when its window gains and loses focus, because Chromium goes on naming a frame the window put focus on after focus moved into another (`docs/keyboard.md`, "Cards and frames").

- The window's own move is a `focus()` on the frame element, from wherever in the window it comes, and says itself that it was one: Firefox tells the page nothing of it.
- A Tab never says where it went.
  The first frame that gained focus since the Tab is the one it went to, and a frame that has focus after it took it.
  Which frame was first is never read from their times ("What the times can order" below).
- A Tab that stays in the page, or in the frame it was pressed in, has made its move.
- A press explains the stay of focus it was made in, or the next one to begin in that frame, and no later one.
- Each word carries the time of the press, Tab or focus it tells of, because a busy frame says it late: a press from before focus moved on explains nothing.
- Firefox names the frame only a moment after the page heard its window lose focus, so the window looks again then.
- A press and what it asks for come by two ways, in no order, so before the window refuses a link or a button it waits, a second at most, for the frame to say its presses.
- Focus a script takes goes back to what had it, once the frame has said which presses it began or a second has passed.
  A frame that already took focus, or still owes an answer, gets a tenth of that.
- A frame that takes focus while the captain types, or from another frame, may have read a key.
  Nothing it asks for counts until its next document, even after a press in it.
  The captain counts as typing until the page has heard no key for two seconds in which it could: a frame can stall the page and take focus while keys wait.
  The page cannot hear words begun while a frame stalls it, so a frame's bridge also says each key it heard, never which:
  a key from after the captain's last act and before any act of theirs put focus in that frame was not meant for it.
  That act counts from when the captain pressed, even when a stalled page hears of it late.
  On a touch screen focus can move only as a tap ends, and then it counts from when the page hears of that.
  Time in another program is no typing, so a card that takes focus meanwhile only gives it back.

### What the times can order

Every frame reads a clock of its own, rounded by its browser, so two frames can date one moment a millisecond or two apart, and up to 50 milliseconds under Firefox's strict privacy setting.

- **Two words of one frame**, and two moments the page itself dates, are in order.
- **Two frames' words**, or a frame's and the page's, less than a tenth of a second apart (`CLOCKS_APART_MS`) are in no order.
  Their times only tell whether a stay of focus is recent enough for a Tab to have begun it, or a press old enough to be spent.
  A press that close to the captain's last act counts once its frame,
  asked after that act,
  still has the focus the press gave it,
  or once that focus surely came after the page's own,
  where the act was made.

Which of two frames had focus first comes from what no clock touches:

- **What a script moved is no Tab's move.**
  A frame's bridge says of each focus whether a script was running as it came.
  The browser never runs one while it moves focus for a Tab, so such a focus is never the one the Tab reached.
  The other way round proves nothing.
- **Only one frame holds focus at a time.**
  A frame that still has focus when asked after another said it lost it came later than that other.
  Whatever began after the focus the Tab was pressed in began after the Tab.
- **A frame says its words in order.**
  Once a Tab's frame is known the window asks every other one, and a focus said after the answer came after the Tab's.
- **A Tab moves on from where the last one led.**
  Tabs pressed one right after another can each hold a frame too briefly for it to be asked.
  Where every focus that may have come before another was itself left by a Tab, that other is where the Tabs led, whichever came first.
- **A Tab that left a frame does not lead back to it.**
  Only another Tab does, so without one that frame's next focus is its own doing.

While none of these settles it, the Tab vouches for no frame, and focus goes back to where Tab was pressed.
Where that was a frame that has since taken focus again itself, focus goes back to the page instead.
Tab again then moves on as usual.

### What remains

- A key typed in the moment before focus goes back can be lost, or land in the frame.
  While the captain types, nothing that frame then asks for opens.
  A script that opens its document anew silences the bridge, and then the first words after two seconds without typing can land there uncounted.
- A screen reader that moves focus into a frame with no press and no Tab is sent back; F6 and Tab reach every frame.
- A script that takes focus again and again, and keeps its page busy each time, can still catch keys, up to a tenth of a second at a time.
- In Chrome, Edge and other Chromium browsers, after the window's own move into a frame, focus another frame takes is seen only once that frame speaks.

The app's other guard, `guardFrameActivation`, does not run in a browser.
It spends the captain's click so no frame can use it, but there the page opens links itself, which the browser's popup blocker allows only while that click is unspent.

`frameEntry.bounded.test.ts` checks the rule over every order of four acts, in a page that hears what Chromium tells it and one that hears what Firefox does.
It then plays shorter orders and the longer ones it names with every mix of clock errors between the frames,
with and without the word that a script moved focus,
and every order of three moves of focus a few milliseconds apart.
`tests/share-page/frame-focus.spec.ts` checks it in Chromium, Firefox and WebKit, `frame-focus-mark.spec.ts` beside it checks there that a frame knows what a script moved,
and `tests/e2e/browser-door-focus.spec.ts` with a card in a paired tab.

