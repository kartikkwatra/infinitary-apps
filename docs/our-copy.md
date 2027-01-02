# Our copy of Infinitary

This repository is a fork of [infinitary-labs/infinitary-apps](https://github.com/infinitary-labs/infinitary-apps), called upstream here.
Its `main` is one upstream stable release with our own patches merged on top.
This page lists every patch and says how our desktop package, Mac app and Android app are built, installed and released.
Everything else works as upstream's pages describe ([the docs index](README.md)).

A patch's details live in the page of the feature it changes, and its entry here says what it does, why we carry it and where to read on.
A patch upstream takes over leaves this page with the release that brings it.

The release `main` stands on is `STABLE_VERSION` in `.github/workflows/android-patched-release.yml`.
`git log --no-merges v<that version>..main` lists every commit this page answers for.
This repository does not hold upstream's newer release tags, so fetch the one you need first:

    git fetch https://github.com/infinitary-labs/infinitary-apps.git tag v0.8.25

## Cards and the window

### Focus mode

- **What:** a moon control beside the project pill, or Ctrl+Shift+D (⇧⌘D on a Mac), holds cards that ask nothing, with no sound or notification.
  Notes already open leave the card list too, so it shows only what asks something and the card being read.
  Cards that ask something are named beside the shown card with one chime.
  Both side panels close meanwhile.
- **Why:** a note that arrives while you work on a card breaks your attention and needs nothing from you.
- **How:** a card with no action is held, whatever its words say (`focusModeHolds`, `src/shared/projectFocus.ts`).
  The first mate's computer keeps the switch, so every window and notifier follows it.
  Read [Project focus](project-focus.md), "Focus mode".

### The card list beside a maximized card

- **What:** with side-by-side views on, a maximized card keeps the list of waiting cards at its left.
  The message box sits lower, so cards are taller, and a panel open on one side no longer takes room from the other.
  A key hint there stands beside the pager, so it covers no count.
- **Why:** a wide window left much of itself empty, and a maximized card hid what else was waiting.
- **How:** `maximizedList` (`src/renderer/src/app/stage/viewColumns.ts`) keeps the list only where the card still gets its room.
  Read [Renderer](renderer.md), "Maximized cards".

### Kinds in the new-card count

- **What:** the count beside the pager reads "2 decisions 1 note" where upstream reads "3 new".
- **Why:** a bare number does not say whether anything asks for you.
- **How:** `CardStack` counts the unseen cards by kind (`newKinds`, `src/renderer/src/design/cards/CardStack.tsx`).
  The phone apps still show the number alone.

### Run in Terminal after a cold start

- **What:** Run in Terminal works on a Linux computer that started Infinitary before its desktop, and the card says a terminal opened only once one has.
- **Why:** such a start knew no display, so no terminal opened until Infinitary restarted.
- **How:** each press asks the user's systemd for the session's display (`src/core/helper/sessionDisplay.ts`).
  Read [Required actions](required-actions.md).

### One sentence fewer in the card instructions

- **What:** card authors are no longer told to open a card about a change with whether people will notice it.
- **Why:** it contradicted our own standing direction on cards.
- **How:** the sentence is gone from `CARD_AUTHORING`, as `src/core/prompts/contract-revisions/cards-drop-change-notice-line.md` records.

### Our build number in Settings

- **What:** Settings, General, Version shows four numbers, such as 0.8.25.1, the last being our build of that release.
- **Why:** upstream's version alone does not say which of our builds runs.
- **How:** the build stamps `infinitaryPatchedBuild` into the package, and the window adds it to the name it shows (`src/core/releaseNotes/shown.ts`).
  The app's own version keeps three numbers, because the update check, release notes and paired computers cannot read four.
  Four numbers starting with 0 are drawn as a version, where upstream hides them as a network address ([Private details](private-details.md)).

## A task's browser

### Copy and paste on Linux

- **What:** text copied in a task's browser reaches your clipboard, and a paste puts your text in once.
- **Why:** background work can draw the browser on a display of its own, whose clipboard is not the desktop's.
- **How:** the input's answer carries a copy back, and pasted words are typed in place of the paste key.
  Read [Task browser](task-browser.md).

### Accounts signed in through

- **What:** when you sign in to a site through another account, that account gets its own question and its own line in Settings.
- **Why:** its sign-in was stored without an entry, so later tasks could not use it on the account's own pages.
- **How:** an account is asked about when you pressed or typed on its page and it stored a new sign-in cookie.
  Read [Task browser](task-browser.md), "Accounts signed in through".

## Heavy runs and the computers that take them

A heavy run is a build or test that waits its turn in a computer's line ([Heavy runs](heavy-runs.md)).

### Waiting runs go to another computer

- **What:** a run declared able to leave, still waiting after 2 minutes, can run on another of your Linux computers, which holds as many as it has room for.
- **Why:** runs queued on one computer while another stood idle.
- **How:** the files go over SSH, and the run gets a memory ceiling there.
  Its log, exit code and declared files come back (`githubRuns.ts`, `ownComputers.ts` and `ownComputerRemote.ts` in `src/core/placed/`).
  A decision model judges whether the run would finish sooner there.
  Read [Heavy runs](heavy-runs.md), "Running on another of your computers".

### Waiting runs go to GitHub

- **What:** when no other computer can take such a run, it can run on a GitHub Codespace, one at a time.
- **Why:** it is spare capacity within GitHub's free monthly core-hours, and the app stops sending before they run out.
- **How:** it needs the `codespace` permission on the GitHub sign-in and a private repository named `infinitary-runs`.
  It uses Codespaces, never GitHub Actions, so used-up Actions minutes do not stop it.
  The System resource scheduler stays on at the update for a home computer whose line has served runs, since only a waiting run can leave.
  Read [Heavy runs](heavy-runs.md), "Running on GitHub".

### Runs reserve 60% of what they declare

- **What:** the line sets aside 60% of a run's declared memory, and the whole of it once the run passes that.
- **Why:** most runs use far less than they declare, so others waited for memory that was free.
- **How:** `MEMORY_RESERVED_SHARE` (`src/core/placed/loadReserve.ts`).
  Read [Heavy runs](heavy-runs.md), "What a run reserves".

### A run's memory counts its daemons

- **What:** a run's measured memory includes the build daemons, test browsers and containers it starts or works through.
- **Why:** they leave the run's process group, so the line saw a fraction of the real use.
- **How:** `RunPrograms` and `usedServers` (`src/core/placed/runPrograms.ts` and `runServers.ts` beside it).
  Read [Heavy runs](heavy-runs.md), "Programs outside the group".

### A waiting task says so

- **What:** a task whose run waits its turn reads Waiting for that computer, with the minutes and the memory it asks and finds free.
- **Why:** it read Working, so nothing showed that the work stood still.
- **How:** `lineWait` on the task's view.
  Read [Heavy runs](heavy-runs.md), "What the task shows".

### More swap for task programs

- **What:** task programs on Linux may use swap up to a third of their memory ceiling, and never more than half of the computer's swap.
- **Why:** upstream's eighth ran out while most of the swap stood free.
  A runaway program can slow the computer for longer before it is stopped.
- **How:** `SWAP_SHARE` and `SWAP_TOTAL_MAX_SHARE` (`src/core/crewGroups.ts`).
  Read [The helper](helper.md).

### Resource readings survive a busy disk

- **What:** a Linux computer's reading stays when one processor core only waited on the disk.
- **Why:** the reading went missing for a moment, and waiting runs did not start meanwhile.
- **How:** read [A core that only waited on the disk](helper/processor-disk-wait.md).

## Tasks and connections

### A closed task ends its programs

- **What:** on Linux, closing a task ends every program it started that nothing else still uses, and the timeline names what stays and why.
- **Why:** servers and build daemons outside the task's folders ran on for days.
- **How:** the close reads the task's own systemd slice (`src/core/tasks/taskGroupPrograms.ts`).
  Read [Leftover programs](leftover-programs.md), "A task's own group".

## Our Mac app

- **What:** a Mac that runs our copy takes no update from the makers' release, by its window or by its home.
- **Why:** either would put an app with none of our patches in our copy's place.
- **How:** the installer removes the copy's installation receipt, so the window offers no update ([macOS installation ownership](mac-installation.md), "Per-copy update ownership").
  The Mac's work refuses the home's update and download orders ([A patched copy's Mac](helper/patched-copy.md)).
- **Approving secret uses after an install:** the Mac's window says when macOS keeps its approval key from a new build, and one press lets it read the key again or makes a new one.
  From then on later builds allow with a copy sealed to the Mac's Secure Enclave.
  Upstream's window says the Mac is not set up and offers no way on.
  Read [Secrets](secrets.md), "Remote decisions".

## The Android app

- **Readable cards and small text:** cards take the theme's card surface and small grey text is darker in light themes, since the grey was hard to read.
  Read [A card's fill, small grey text and left edge](android/card-readability.md).
- **Arrows stay beside the message box:** new cards and calls no longer move the card arrows and count under the card on a phone as narrow as 360 dp.
  A call's controls stand above the message box instead.
  Upstream's row switches between the two places, which reads as the layout changing on its own.
  Read [Reading a card nearly full screen](android/reading-nearly-full-screen.md).

Android patches change the Android app only; the iPhone and iPad app stays as upstream has it, apart from files generated from shared code.

## Changes only developers see

- The Arch,
  Ubuntu and Fedora packages' launcher (`packaging/linux/launcher/infinitary`) starts the app in its own folder rather than in `/opt/infinitary`,
  so our copy in the home folder starts itself.
  `tests/own-install.integration.test.ts` runs our installer with that launcher and fails its commands one at a time.
- Parts of large files moved into files of their own, with no change in behavior: `src/core/placed/loadClaims.ts`, `src/core/placed/runUse.ts` and `src/shared/personal/waitContracts.ts`.
- `src/main/host/linuxFreshAuthentication.test.ts` never asks the system's polkit, which opened a password prompt where Infinitary is installed.
- `tests/browser/languageSweep.ts` skips the top bar's Wrapped button, which shows in December only and made two browser tests fail in every other month.
- `src/core/storage/taskSearchWords.test.ts` reads recent tasks by today's date, since upstream's fixed date passed on January 1, 2027.
- `src/core/orchestrator/buildMenu.bounded.test.ts` and `tests/outside-start.bounded.test.ts` let go of each finished case, since each passed a worker's 2 GiB limit.
- `src/core/forge/providers/github/manyRuns.bounded.test.ts` gives its longest case a minute, since it takes seven times as long after `buildMenu.bounded.test.ts` in the same worker.
- `tests/patched-mac-swap.integration.test.ts` runs the Mac installer's swap through each way it can fail, with the macOS commands stood in.
- `own-main-build/` holds the desktop build and the Mac build and installer, and `.github/workflows/android-patched-release.yml` the Android release.

## Building the desktop package

`own-main-build/build-patched.sh <upstream tag> <build number>` builds an Arch package from the tip of `main`, and installs nothing.
Its [README](../own-main-build/README.md) holds the numbering, the settings and what it needs.
Upstream's own packages are in [Linux packages](linux-packages.md).

The build is heavy, so a crewmate runs it through the heavy-run line ([Heavy runs](heavy-runs.md)).
Each heavy step takes its own place in the line: installing the packages, building the Tailscale helper, building the app, making the Ubuntu package and making the Arch package.
One run around the whole build failed on the work computer for lack of memory.
The app build (`pnpm build`) joins the line by itself (`scripts/build.ts`).
The script starts the other four directly, so a crewmate runs a temporary copy of it with `infinitary-load-axi run` before each of them, and never puts `pnpm build` or the whole script inside one.

## Installing the desktop package

After each merge,
the package is built from `main` and installed on both of our computers:
the work computer,
which runs tasks for the home computer,
then the home computer,
where the first mate lives,
once the work computer is healthy.
Both run Arch Linux on x64 and take the same version, so either can use the package the other built.
A crewmate does it, with no administrator password and nobody at either computer.

The app we run is a copy of the package's folder at `~/.local/share/infinitary-app/app`, with the copy before it beside it as `app.prev`.
The user service, the menu entry and the command in `~/.local/bin` start that copy.
The system `infinitary-bin` package stays installed for its dependencies and its polkit policy, which only root can put in place.

1. Read the installed build in Settings, General, Version, and build with the next number.
2. Run `own-main-build/install-patched.sh <package file>` on the computer to update.
   It does not wait for tasks to finish: 60 seconds after it starts, it stops Infinitary and every task working there.
3. After the service is back, read `~/.local/share/infinitary-app/install-result`.
   `install.log` beside it says what happened.
4. On the work computer, check that it reconnected to the home computer and that its System resource scheduler switch still reads on.

Once, on each computer's first copy in the home folder, someone at that computer also opens a Secrets confirmation and checks that it appears.
Later installs need no such check, since the script refuses a package whose polkit policy would answer differently from the installed one.

The script checks and unpacks the package first, and changes nothing that runs when it finds a reason to refuse:

- a dependency is not installed;
- a file outside the app's folder, such as the polkit policy, is new or changed, or the package has an install script;
- a library the app needs is missing;
- the package's launcher always starts `/opt/infinitary`, as builds before this page's way of installing do, or its version is not the package's.

The first three need root, and the script says so: install that package with `sudo pacman -U <package file>` once, then run the script again.
A polkit policy that differs only in the words its prompt shows is no reason to refuse: the installed words stay until someone installs that package with pacman.

The rest runs as a user unit of its own, `infinitary-install`, so it finishes after the service it stops has closed the terminal or task that started it.
It closes this profile's open window, stops the service after asking the run to stop, as the app's own Stop does, copies the saved data, swaps the folders in one rename and starts the new copy.
The copy counts as healthy when the service runs the new program, reports connected and still runs a minute later.
Otherwise, or when a step fails, the unit puts the old copy and the saved data back and starts it.
What the new copy left of that data is kept in `data-failed`, and the refused copy in `app.failed`.
`install-result` reads `installed <version>`, `rolled back from <version>: …`, `not installed: …` or `failed: …`; only the last may leave Infinitary stopped.
A crewmate tells the person only when the result is not `installed`.
Once the service is healthy again, the unit opens the window it closed, from the copy that runs.

The saved data it copies is the database, its write log, the saved-data format marker and the knowledge database; on the work computer, its work records.
Anything the new copy wrote elsewhere stays after a return.

The app's update check compares the three-number version, so its notice still offers the next upstream release, with a command to copy.
That command, like any system update, changes only the system package, which our service and menu entry do not start.
The release goes into `main` first all the same ("Taking a new upstream release").

## Building and installing the Mac app

A Mac compiles its own copy, so no build waits for a Mac on GitHub and none is downloaded.
A Mac gets a build only once its home computer runs the same upstream release, so install the home computer first.
After each such install, a crewmate on the Mac does the rest, whenever the Mac is awake.

1. Bring a checkout of `main` up to date on the Mac.
2. Run `bash own-main-build/build-mac.sh <build number>` with the next number for the current release.
   It builds a universal app from that commit, at low priority, then installs it.
   Each heavy step takes its place in the app's line by itself, so do not wrap the script in `infinitary-load-axi run`.
3. Read the last line of `~/Library/Logs/infinitary-patched-install.log`: `installed`, `went back` or `unchanged`, with the reason.

Once, on each Mac, the crewmate installs Apple's Command Line Tools, and the script stops before changing anything where they are missing.
`softwareupdate --list` names them and `softwareupdate --install "<that name>"` installs them, which asked an administrator account for no password.
Where the list does not name them, `xcode-select --install` opens Apple's window for someone at the Mac.
It fetches Node, Go and pnpm itself into `~/Library/Caches/infinitary-patched/tools`, so no administrator password or Xcode is needed.

The installer does not wait for anyone to stop using the app.
It quits Infinitary and stops the Mac's background work, so anything running there is cut off and words typed but not sent are lost, then opens the window again.
A process of the app that has not ended a minute after being asked is ended by force, and the log names it.
It changes nothing when the download does not match its checksum, when the build does not start on a profile of its own, or when Homebrew installed Infinitary, whose upgrade would replace our copy.

The app goes to `/Applications`, or to `~/Applications` where the account cannot write there or macOS refuses the replacement.
A kept copy the Mac's background work starts from is replaced too.
The copy that was there stays in `~/Library/Application Support/infinitary-patched`, and comes back if the new one does not stay up.

Each build is signed on the Mac with one self-signed certificate that the first install makes there,
in a keychain of its own under `~/.infinitary/patched-codesign` ([Local code signing](local-code-signing.md)). macOS ties privacy permissions to that certificate,
so they hold from build to build while it stays.
Removing that folder makes the next build a different app to macOS, which asks for them again.
Keychain items do not follow it: macOS ties each to the one build it was allowed for, since the certificate is not Apple's ([Local code signing](local-code-signing.md), "An item's partition").
So expect to type the Mac's password and choose Always Allow once after each install, for each item the app uses.
Approving secret uses asks for that once,
not after each install:
a card in the Mac's window and its row in Settings → Devices offer Unlock approvals,
and later builds use a copy sealed to the Mac's Secure Enclave ([Secrets](secrets.md),
"Remote decisions").
A Mac without a Secure Enclave is asked after each install.
The certificate and its key stay on that Mac.

## Releasing the Android app

The person starts or asks for a release; merging publishes nothing.

1. Run the Patched Android release workflow on `main` by hand, with the next build number for the current release.
   GitHub's machines build it, never our computers.
2. The workflow publishes `android-v<release>.<build>` on this repository's releases page and marks it Latest.
3. On the phone, open that page and download the APK, which installs over the build before it.

The desktop and Android builds are numbered separately, so the same number does not mean the same commit; each Android release names its commit.
[A fork's patched releases](android/patched-releases.md) holds the signing and version codes.
The `android-patches` branch holds the source of the releases made before `main` carried the Android patches, and stays.

## Taking a new upstream release

1. Fetch the upstream release's tag, as at the top of this page, and merge it into `main` through a branch, keeping its history, because the build refuses a branch that does not contain the tag.
2. Where upstream now does what a patch did, drop the patch and its entry here.
3. Run the generators again rather than merging generated files by hand ([Testing](testing.md)).
4. Set `STABLE_VERSION` and `STABLE_CODE` in `.github/workflows/android-patched-release.yml`.
5. Start both build numbers again at 1.

New notes go in files of their own where a page has a folder ([the docs index](README.md), "Pages that grow by files"), so upstream's edits to the page do not clash with ours.

## What differs on GitHub

These workflows of upstream's are turned off in this repository's Actions settings:
`contributor-agreement`, `careful-review-check`, `check-file-flag`, `docs-site`, `failed-checks` and `share-page`.
Their files stay, so a new release does not clash with their removal.
The first three screen pull requests from outside contributors, and test nothing in the app.
Upstream's own alpha, stable, Mac, Windows, iPhone and Google Play releases ([Alpha, stable and public downloads](alpha.md)) are not ours: this repository publishes only the Android release above.
A pull request to upstream follows upstream's rules, its Careful review included ([Contributing](../CONTRIBUTING.md)).
