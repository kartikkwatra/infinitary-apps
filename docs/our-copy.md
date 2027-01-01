# Our copy of Infinitary

This repository is a fork of [infinitary-labs/infinitary-apps](https://github.com/infinitary-labs/infinitary-apps), called upstream here.
Its `main` is one upstream stable release with our own patches merged on top.
This page lists every patch and says how our desktop package and Android app are built, installed and released.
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

## The Android app

- **Readable cards and small text:** cards take the theme's card surface and small grey text is darker in light themes, since the grey was hard to read.
  Read [A card's fill, small grey text and left edge](android/card-readability.md).
- **Arrows stay beside the message box:** new cards and calls no longer move the card arrows and count under the card on a phone as narrow as 360 dp.
  A call's controls stand above the message box instead.
  Upstream's row switches between the two places, which reads as the layout changing on its own.
  Read [Reading a card nearly full screen](android/reading-nearly-full-screen.md).

Android patches change the Android app only; the iPhone and iPad app stays as upstream has it, apart from files generated from shared code.

## Changes only developers see

- Parts of large files moved into files of their own, with no change in behavior: `src/core/placed/loadClaims.ts`, `src/core/placed/runUse.ts` and `src/shared/personal/waitContracts.ts`.
- `src/main/host/linuxFreshAuthentication.test.ts` never asks the system's polkit, which opened a password prompt where Infinitary is installed.
- `tests/browser/languageSweep.ts` skips the top bar's Wrapped button, which shows in December only and made two browser tests fail in every other month.
- `src/core/storage/taskSearchWords.test.ts` reads recent tasks by today's date, since upstream's fixed date passed on January 1, 2027.
- `src/core/orchestrator/buildMenu.bounded.test.ts` and `tests/outside-start.bounded.test.ts` let go of each finished case, since each passed a worker's 2 GiB limit.
- `src/core/forge/providers/github/manyRuns.bounded.test.ts` gives its longest case a minute, since it takes seven times as long after `buildMenu.bounded.test.ts` in the same worker.
- `own-main-build/` holds the desktop build, and `.github/workflows/android-patched-release.yml` the Android release.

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

After each merge, the package is built from `main` and installed on both of our computers: the home computer, where the first mate lives, and the work computer, which runs tasks for it.
Both run Arch Linux on x64 and take the same version, so either can use the package the other built.

1. Read the installed build with `pacman -Q infinitary-bin`, and build with the next number.
2. Wait for a moment when no task is working on that computer and none of its heavy runs is going, since the install stops Infinitary and its crew.
3. Stop the background service with `systemctl --user stop <service>`, which is Infinitary's orderly stop.
   On the home computer the service is `com.getinfinitary.infinitary.run.service`, and on the work computer `com.getinfinitary.infinitary.work.service`.
4. Install the package: `sudo pacman -U <package file>`.
5. Start the service again with `systemctl --user start <service>`, also when the install failed.
6. Quit and reopen Infinitary's window, since an open window keeps running the old version.
7. Check that `pacman -Q infinitary-bin` and Settings, General, Version show the new build, and that the service is active.
   On the work computer, also check that it reconnected to the home computer and that its System resource scheduler switch still reads on.

A terminal Infinitary opened belongs to the service that step 3 stops, and closes with it.
So on the home computer one script runs steps 3 to 5 as a system unit of its own (`systemd-run`), which finishes without the terminal.
The script asks for the administrator password once and is kept beside the packages, outside this repository, because it names one package file.
Only the person can enter that password, so on the home computer the install is their step.
On the work computer a crewmate builds the package and runs the steps.

The app's update check compares the three-number version, so its notice still offers the next upstream release, with a command to copy.
That command, like any system update that finds a newer `infinitary-bin`, replaces our package with one that has none of our patches.
The release goes into `main` first instead ("Taking a new upstream release").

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
