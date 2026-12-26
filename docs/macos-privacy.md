# macOS's privacy questions and the crew's programs

macOS protects the folders where other apps keep their private data.
When a process the app started reads one, macOS asks a person "Infinitary would like to access data from other apps."
It names Infinitary because Infinitary started the crewmate, and the crewmate never sees the dialog: its command waits until a person answers or stops it.
A crewmate's search of the whole disk or the home folder is what walks into those folders (INF-1217).

## Fewer searches

A crewmate names a folder instead of searching for it:

- A crewmate's `tasks` with `projects` true lists every project's key, name and folder on the computer where the first mate lives (`TaskQueryReach.projectFolder`, `src/core/tasks/taskQuery.ts`).
- A by-key `tasks` read names `computer`, the computer the task's crewmate ran on, and `evidence_folder`, its evidence folder there (`CrewToolHooks.taskQueryReach`), so a file on another computer is a gap to report rather than a search.
- The crewmate's evidence note says to search only folders it can name, never the whole disk or the home folder (`crewmateEvidenceNote`, `src/core/pi/piResources.ts`).
  It sits in the per-task note, outside the crewmate's fixed context (`tests/crewmate-fixed-context.test.ts`).

Nothing blocks a crewmate that searches widely anyway; that search still raises the dialog.

## The dialog's reason

The app ships `NSAppDataUsageDescription` in `electron-builder.yml`, which the local app's config inherits, and `tests/release-contract.test.ts` holds its words.
They say a crewmate's search reached another app's files and that Don't Allow is usually fine.
The dialog shows the same words for every such question, so they cannot name the task; the task's own record does (below).

## The privacy watch

On macOS the app reads macOS's own privacy log while it runs (`AppDataWatch`, `src/core/privacy/appDataWatch.ts`), with `/usr/bin/log stream --style ndjson` and a predicate on tccd's `AUTHREQ_` lines.
A live read needs no password on an administrator account; where it cannot start, the watch ends quietly and records nothing.

1. A request's context line names its service; the watch keeps `kTCCServiceSystemPolicyAppData` requests only.
2. Its attribution line names the process macOS holds responsible and the process that reached the data; the watch keeps a request whose responsible process is the app's own.
3. It finds the task: the process, or the nearest of its parents, works inside a live task's working copy on this computer (`taskOfProcess`, through macOS's `ps` and `lsof`).
4. If the request still has no answer once the task is found, the task's timeline gets a progress line from the host that it waits on macOS, which stands as its Now.
5. When macOS writes the result line, the timeline gets a second line naming the answer, Allow or Don't Allow.
6. If the log reader ends on its own while a task still waits, that task gets a closing line saying the app can no longer tell when macOS has the answer, so the waiting line never stands for good.

A request macOS answers at once from an earlier choice shows no dialog and records nothing.
One search's several requests make one waiting line and one answered line.
Every desktop window shows the live question on the task’s Info tab.
**Stop the command** names the task and the watch’s current request, not a process number.
The watch checks that the same process still belongs to the task, has the same birth stamp and still has an unanswered question, then ends it without granting access.
This stops a command, not the task, and does not save a macOS permission decision.
An earlier line in the record never lets a window stop a later command.

In Settings → Devices, the first mate’s Mac checks Local Network access with a short Bonjour browse.
Only a policy denial names that Mac as needing permission in System Settings → Privacy & Security → Local Network.
For either question, a window on another Mac offers **Open Screen Sharing** for the address it paired with, never an address a page supplies.
The first mate’s Mac must already allow Screen Sharing.
On its own screen the person can answer macOS directly, so the window offers no button and refuses to open `vnc://` to itself.

What it does not cover:

- A task on another computer that runs work: this watch reads this computer's log, for this computer's crewmates.
- The log's format is Apple's and undocumented, so a macOS update can change it; the parser reads only the fields above and passes over any line it cannot read.
- It reads a request that waits on a person by the same three lines, its result written once the person answers.

## A folder the first mate asks about

macOS also protects Documents, Desktop, Downloads, and removable and network volumes, and asks before the app's own process opens one.
That question holds the read until a person answers on that Mac's own screen, which a Mac used without one may never get (issue #1546).
The first mate's `locate_project` lists `~/Documents` among its roots, and project setup checks the folder a proposal names, so either can meet the question.

Those reads go through Node's thread pool, never the main thread, and their callers wait at most `FOLDER_READ_LIMIT_MS`, 4 seconds, for each step (`src/core/workspace/heldReads.ts`).
`locate_project` has two steps: listing its roots, then looking inside the candidates it picked.
A folder still being read at the limit is left out of `locate_project`'s candidates and named in its answer; a held folder check refuses the proposal naming it.
On a Mac the answer says macOS is most likely asking on that Mac's own screen, and that someone there or on Screen Sharing can answer, or Full Disk Access answers it for every folder.
A path has one read at a time: a later ask joins the held read instead of holding another of the pool's four threads, and once macOS has its answer the next ask reads the folder again.

The privacy watch above does not see these questions: it keeps App Data requests that a crewmate's process makes.

## A crewmate's program and the microphone

macOS gives a permission to a whole app and holds Infinitary responsible for every program it starts.
So once a person allows Infinitary the microphone for dictation and calls, any program a crewmate runs could open it with no question.
The app stops such a program as soon as macOS's log names it (`CaptureWatch`, `src/core/privacy/captureWatch.ts`), on the home and on every Mac that runs work for it.

`CAPTURE_DEVICES` (`src/shared/captureDevices.ts`) is the one list of what is watched: macOS's name for the permission, the wake's word and the Activity lines.
Another device is one more entry there and its two catalog messages.

1. A request's context line names its service and whether it is a state check.
   `preflight=yes` only asks whether the permission is held,
   as browsers and `say` do when they start,
   and is passed over;
   `preflight=no` asks for the device. macOS logs a program's own question for access (`AVCaptureDevice.requestAccess`) the same way as an opening,
   so a program that only asks is stopped too.
2. Its attribution line names the responsible process and the program.
   The watch acts only when the responsible process is this app's own background process and the program is another one.
   Once the background process that started a program has ended,
   as at an update,
   macOS names the program itself as responsible,
   beside the app's file (`responsible_path`);
   the watch acts on that too,
   except for a program from the app's own bundle.
3. The program is paused (`SIGSTOP`) before anything else is read.
   A program whose file is in the app's own bundle is looked up first instead, so dictation never pauses.
4. It is let go when it is the app's own:
   a helper the app started directly for no task,
   or anything under the task browser's Chrome,
   where a site gets a device only on a person's yes (`ProcessRoots.addOwnBrowser`).
   A program started with Chromium's switch for a made-up microphone, `--use-fake-device-for-media-stream`, with or without a value, is let go too, as the captain chose:
   macOS logs a real request for it, but it takes in no sound, and a crewmate's test of a voice feature would fail without it.
   A program that carries the switch on purpose is therefore not stopped.
   Where the process table cannot be read, the program's parents are read one at a time.
5. It is let go when macOS refused the request.
6. Otherwise its task is found by what the app started, else by its working folder, and the program is ended (`SIGKILL`), named or not.

The stop travels in that computer's load reading (`captureStops`) for ten minutes.
While a crewmate works or a screen shows the computers, the home reads it every two seconds.
At rest, a stop on the home asks for that reading at once,
and the home reads each other Mac's once a minute (`ComputerResourceFeed.readAtRest`).
The home writes one Activity line on the task and wakes its crewmate once (`CaptureStopNotices`, `src/core/placed/captureStopNotices.ts`).
A stop no open task owns gets its line in the general Activity.
A program started again in a loop is stopped every time and named once in ten minutes.

What it does not do:

- It acts after the device has opened, never before: a program can take in sound until its request is read from the log and it is paused.
  Only a signed helper of its own for the app's recording, so that macOS never gives the crew's programs the permission, would prevent the opening itself; it is not built.
- `log stream` needs an administrator account.
  On a standard account nothing is watched.
- One reader serves both watches and is begun again when it ends, after 5 seconds, doubling to 5 minutes (`sharedPrivacyLog`).
  A program that opens the device in between is not seen.
- A program that made itself its own responsible app is not seen: it needs its own permission, which macOS asks a person for.
- Only macOS has such a log; Windows and Linux are not watched.

## Stand-ins

A development run takes a stand-in for the log reader,
`INFINITARY_PRIVACY_LOG`;
every journey runs one that prints nothing unless the spec names its own (`tests/helpers/privacyLogStandIn.ts`),
in the launched app and,
through `tests/e2e/globalSetup.ts`,
in a work computer's helper a spec runs in its own process,
so no test reads this Mac's own privacy log.
The home and a computer that runs work choose their reader in one place (`privacyLogHere`), and the unit tests name a reader that prints nothing (`tests/helpers/vitestGlobalSetup.ts`).
`tests/e2e/macos-privacy.spec.ts` prints a real request's lines from inside a seeded task's working copy and reads the task's Now.
